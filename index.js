/**
 * AI News Bot - Cloudflare Worker
 *
 * Workflow:
 * 1. Cron trigger ทุก 1 ชั่วโมง
 * 2. ดึง RSS จากแหล่งข่าว AI
 * 3. กรองเฉพาะข่าวที่ยังไม่เคยส่ง (เช็คใน KV)
 * 4. กรองเฉพาะที่เกี่ยวกับ dev/AI tools
 * 5. ให้ Gemini สรุป (ย่อ + วิเคราะห์)
 * 6. ส่งเข้า Discord ผ่าน Webhook
 */

export default {
  // Cron trigger handler
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runNewsCheck(env));
  },

  // Manual trigger via HTTP (สำหรับทดสอบ)
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/run') {
      await runNewsCheck(env);
      return new Response('News check completed', { status: 200 });
    }
    return new Response('AI News Bot is running. POST /run to trigger.', { status: 200 });
  },
};

async function runNewsCheck(env) {
  console.log('🔍 Starting news check...');

  const sources = JSON.parse(env.NEWS_SOURCES);
  const allItems = [];

  // Map ของ source name → official flag (ใช้ตอน render embed)
  const sourceOfficial = Object.fromEntries(
    sources.map((s) => [s.name, !!s.official])
  );

  // 1. ดึง RSS แบบขนาน (เร็วและประหยัด CPU time)
  const fetchPromises = sources.map(async (source) => {
    try {
      const items = await fetchRSS(source.url, source.name);
      return items;
    } catch (err) {
      console.error(`Failed to fetch ${source.name}:`, err.message);
      return [];
    }
  });

  const results = await Promise.all(fetchPromises);
  results.forEach((items) => allItems.push(...items));

  console.log(`📰 Fetched ${allItems.length} total items`);

  // 2. กรองเฉพาะข่าวที่ยังไม่เคยส่ง (ใช้ link เป็น key)
  const newItems = [];
  for (const item of allItems) {
    const key = `seen:${hashString(item.link)}`;
    const seen = await env.SEEN_NEWS.get(key);
    if (!seen) {
      newItems.push(item);
    }
  }

  console.log(`✨ Found ${newItems.length} new items`);

  if (newItems.length === 0) {
    console.log('No new news. Exiting.');
    return;
  }

  // 3. กรองเฉพาะที่เกี่ยวกับ dev (ใช้ keyword filter ก่อน เพื่อประหยัด token)
  const devKeywords = [
    'api', 'sdk', 'framework', 'library', 'developer', 'dev tool',
    'github', 'open source', 'cli', 'code', 'coding', 'programming',
    'claude code', 'cursor', 'copilot', 'mcp', 'agent', 'llm',
    'release', 'launch', 'update', 'feature', 'model', 'fine-tun',
    'rag', 'embedding', 'vector', 'inference', 'token', 'prompt',
  ];

  const devRelated = newItems.filter((item) => {
    const text = (item.title + ' ' + item.description).toLowerCase();
    return devKeywords.some((kw) => text.includes(kw));
  });

  console.log(`💻 ${devRelated.length} items are dev-related`);

  if (devRelated.length === 0) {
    // บันทึกว่าเห็นข่าวแล้ว แม้จะไม่ส่ง
    await markAsSeen(env, newItems);
    return;
  }

  // จำกัดไม่เกิน 10 ข่าวต่อรอบ (ประหยัด token + ไม่สแปม)
  const toProcess = devRelated.slice(0, 10);

  // 4. ให้ Gemini สรุปแบบ batch (ประหยัด token กว่ายิงทีละข่าว)
  const curated = await summarizeWithGemini(toProcess, env.GEMINI_API_KEY);

  console.log(`🎯 Gemini คัดเหลือ ${curated.length} ข่าว`);

  // 5. ส่งเข้า Discord ทีละข่าว (แต่ละข่าวเป็น embed สวยๆ)
  if (curated.length > 0) {
    await sendNewsToDiscord(curated, sourceOfficial, env.DISCORD_WEBHOOK_URL);
  } else {
    console.log('ไม่มีข่าวที่น่าสนใจสำหรับ dev ในรอบนี้');
  }

  // 6. Mark ว่าส่งแล้ว
  await markAsSeen(env, newItems);

  console.log('✅ Done!');
}

/**
 * RSS Parser แบบ lightweight (ไม่ใช้ library เพื่อประหยัด bundle size)
 */
async function fetchRSS(url, sourceName) {
  const response = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 AI News Bot' },
    cf: { cacheTtl: 300 }, // cache 5 นาทีที่ Cloudflare edge
  });

  if (!response.ok) throw new Error(`HTTP ${response.status}`);

  const xml = await response.text();
  return parseRSS(xml, sourceName);
}

function parseRSS(xml, sourceName) {
  const items = [];

  // จัดการทั้ง RSS (<item>) และ Atom (<entry>)
  const itemRegex = /<(?:item|entry)>([\s\S]*?)<\/(?:item|entry)>/g;
  const matches = xml.matchAll(itemRegex);

  for (const match of matches) {
    const block = match[1];

    const title = extractTag(block, 'title');
    const link = extractLink(block);
    const description = extractTag(block, 'description') || extractTag(block, 'summary') || '';
    const pubDate = extractTag(block, 'pubDate') || extractTag(block, 'published') || extractTag(block, 'updated');

    if (title && link) {
      items.push({
        source: sourceName,
        title: cleanText(title),
        link: link.trim(),
        description: cleanText(description).slice(0, 500),
        pubDate,
      });
    }

    if (items.length >= 5) break; // เอาแค่ 5 ข่าวล่าสุดต่อ source
  }

  return items;
}

function extractTag(xml, tag) {
  const cdataRegex = new RegExp(`<${tag}[^>]*><!\\[CDATA\\[([\\s\\S]*?)\\]\\]><\\/${tag}>`);
  const cdataMatch = xml.match(cdataRegex);
  if (cdataMatch) return cdataMatch[1];

  const regex = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`);
  const match = xml.match(regex);
  return match ? match[1] : '';
}

function extractLink(xml) {
  // RSS ใช้ <link>url</link>, Atom ใช้ <link href="url"/>
  const atomMatch = xml.match(/<link[^>]+href="([^"]+)"/);
  if (atomMatch) return atomMatch[1];

  const rssMatch = xml.match(/<link>([^<]+)<\/link>/);
  return rssMatch ? rssMatch[1] : '';
}

function cleanText(text) {
  return text
    .replace(/<[^>]+>/g, '') // ลบ HTML tags
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * เรียก Gemini API ให้คัด+สรุปข่าวเป็น JSON array (ฟรี, ภาษาไทยดี)
 * Return: [{title, source, link, score, summary, analysis}, ...]
 */
async function summarizeWithGemini(items, apiKey) {
  const newsList = items
    .map(
      (item, i) =>
        `[${i + 1}] ${item.source}\nหัวข้อ: ${item.title}\nรายละเอียด: ${item.description}\nลิงก์: ${item.link}`
    )
    .join('\n\n');

  const prompt = `คุณคือ AI ที่ช่วยคัดและสรุปข่าวด้าน AI/Dev สำหรับ developer ภาษาไทย

ข่าวต่อไปนี้ ${items.length} ข่าว:

${newsList}

หน้าที่:
1. คัดเฉพาะข่าวที่ developer ควรรู้ (product release, API, tool/framework, technical insight)
2. ตัดข่าวที่เป็น hype, business news, funding round ที่ไม่กระทบงาน dev ออก
3. ให้คะแนนความน่าสนใจสำหรับ dev ไทย 1-10
   - 9-10 = ต้องอ่านเลย, เปลี่ยนเกมจริง
   - 7-8 = น่าสนใจมาก, น่าจะใช้งานได้
   - 5-6 = น่าสนใจ, เก็บไว้รู้ก็ดี
   - 1-4 = ผ่านได้ (ไม่ต้องส่งกลับมา)

ตอบเป็น JSON array ของข่าวที่คัดแล้ว (ไม่มี markdown code block) ตาม schema:
[
  {
    "title": "หัวข้อข่าวสั้นๆ ภาษาไทย (ไม่เกิน 100 ตัวอักษร)",
    "source": "ชื่อแหล่ง",
    "link": "URL ต้นฉบับเดิม",
    "score": 8,
    "summary": "สรุปประเด็นหลัก 2-4 ประโยค ภาษาไทย",
    "analysis": "วิเคราะห์ผลกระทบต่อ dev 2-3 ประโยค ภาษาไทย"
  }
]

เกณฑ์: ส่งคืนเฉพาะข่าวที่ score >= 5
ถ้าไม่มีข่าวที่น่าสนใจเลย ตอบ []
ตอบเป็น JSON เท่านั้น ห้ามมีคำอื่น`;

  const model = 'gemini-2.5-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.7,
        maxOutputTokens: 4000,
        responseMimeType: 'application/json',
      },
    }),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Gemini API error: ${error}`);
  }

  const data = await response.json();
  const text = data.candidates[0].content.parts[0].text;

  try {
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed)) return [];
    // เรียงจาก score สูงไปต่ำ
    return parsed
      .filter((x) => x.title && x.link && typeof x.score === 'number')
      .sort((a, b) => b.score - a.score);
  } catch (err) {
    console.error('JSON parse error:', err.message, '\nRaw:', text.slice(0, 500));
    return [];
  }
}

/**
 * ส่งข่าวเข้า Discord ทีละข่าว ในรูปแบบ embed สวยๆ
 * แต่ละข่าว = 1 message (title ตัวใหญ่, แถบสีตาม score, แยกชัดเจน)
 */
async function sendNewsToDiscord(newsItems, sourceOfficial, webhookUrl) {
  for (const item of newsItems) {
    const isOfficial = sourceOfficial[item.source] === true;
    const embed = buildNewsEmbed(item, isOfficial);

    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        embeds: [embed],
        allowed_mentions: { parse: [] },
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      console.error('Discord error:', error);
    }

    // หน่วงกัน rate limit (Discord webhook = 30 req/min)
    await new Promise((r) => setTimeout(r, 600));
  }
}

/**
 * แปลงข่าว 1 อันเป็น Discord Embed
 * - title ตัวใหญ่ + คลิกได้
 * - แถบสีซ้ายสะท้อนคะแนน
 * - แสดง score เป็นดาว + ตัวเลข
 */
function buildNewsEmbed(item, isOfficial) {
  const score = Math.max(1, Math.min(10, Math.round(item.score)));
  const sourceBadge = isOfficial ? '✅ Official' : '📰 Third-party';

  // สีแถบซ้ายตาม score
  let color;
  let emoji;
  if (score >= 9) {
    color = 0xff3b30; // แดง - ต้องอ่าน
    emoji = '🔥';
  } else if (score >= 7) {
    color = 0xff9500; // ส้ม - น่าสนใจมาก
    emoji = '⭐';
  } else if (score >= 5) {
    color = 0xffcc00; // เหลือง - น่าสนใจ
    emoji = '✨';
  } else {
    color = 0x8e8e93; // เทา - ปานกลาง
    emoji = '📌';
  }

  // ดาวแสดงคะแนน (10 ดวง)
  const filled = '★'.repeat(score);
  const empty = '☆'.repeat(10 - score);

  return {
    title: `${emoji} ${truncate(item.title, 250)}`,
    url: item.link,
    color,
    description: truncate(item.summary, 1000),
    fields: [
      {
        name: '💡 วิเคราะห์ + ผลกระทบต่อ dev',
        value: truncate(item.analysis, 1000),
        inline: false,
      },
      {
        name: '🎯 ความน่าสนใจ',
        value: `${filled}${empty}  **${score}/10**`,
        inline: false,
      },
    ],
    footer: {
      text: `${sourceBadge}  •  ${item.source}`,
    },
    timestamp: new Date().toISOString(),
  };
}

function truncate(text, max) {
  if (!text) return '';
  return text.length <= max ? text : text.slice(0, max - 1) + '…';
}

/**
 * บันทึกใน KV ว่าเห็นข่าวแล้ว (TTL 30 วัน เพื่อไม่ให้ KV บวม)
 */
async function markAsSeen(env, items) {
  const promises = items.map((item) => {
    const key = `seen:${hashString(item.link)}`;
    return env.SEEN_NEWS.put(key, '1', {
      expirationTtl: 60 * 60 * 24 * 30, // 30 วัน
    });
  });
  await Promise.all(promises);
}

/**
 * Hash function สั้นๆ (KV key ไม่ควรยาวเกิน)
 */
function hashString(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash |= 0;
  }
  return Math.abs(hash).toString(36);
}
