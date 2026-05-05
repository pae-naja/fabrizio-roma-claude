# 🤖 AI News Bot - คู่มือ Deploy

แอปนี้จะ:
- ดึงข่าว AI จาก 6 แหล่ง (Anthropic, OpenAI, Google DeepMind, TechCrunch, Hacker News, Simon Willison) ทุก 1 ชั่วโมง
- กรองเฉพาะข่าวที่เกี่ยวกับ dev
- ให้ Gemini Flash สรุปแบบย่อ + วิเคราะห์
- ส่งเข้า Discord (ผ่าน Webhook)

**ค่าใช้จ่าย: 0 บาท/เดือน** (Gemini Flash ฟรี + Cloudflare/Discord ฟรีหมด)

---

## 📋 สิ่งที่ต้องเตรียม

1. บัญชี Cloudflare (ฟรี) → cloudflare.com
2. Google Gemini API key (ฟรี) → aistudio.google.com
3. Discord account + server ส่วนตัว (ฟรี)
4. Node.js ติดตั้งในเครื่อง

---

## 🚀 Step 1: สร้าง Discord Webhook (3 นาที)

1. เปิด Discord (desktop หรือ web) → สร้าง server ส่วนตัวถ้ายังไม่มี (กดปุ่ม `+` ด้านซ้าย → Create My Own → For me and my friends)
2. คลิกขวาที่ช่อง (channel) ที่ต้องการให้ bot ส่งข่าว → **Edit Channel**
3. เมนูซ้าย → **Integrations** → **Webhooks** → **New Webhook**
4. ตั้งชื่อ webhook (เช่น "AI News Bot") เลือกรูปได้ตามใจ
5. กด **Copy Webhook URL** → **เก็บ URL นั้นไว้**
   - ตัวอย่าง: `https://discord.com/api/webhooks/1234567890/abcXYZ...`

### ตั้งค่าแจ้งเตือนบนมือถือ

1. ติดตั้ง Discord app บนมือถือ → login
2. กดที่ชื่อ server → Notification Settings → เลือก **All Messages**
3. เปิด push notification ของ Discord ในระบบ iOS/Android

---

## 🔑 Step 2: รับ Gemini API Key (2 นาที)

1. ไปที่ https://aistudio.google.com
2. Login ด้วย Google account
3. กดปุ่ม **Get API key** (มุมซ้ายบน) → **Create API key**
4. เลือก project (หรือสร้างใหม่ก็ได้) → copy key เก็บไว้
5. **ไม่ต้องผูกบัตรเครดิต** — free tier ใช้ได้เลย (1,500 req/วัน, 15 req/นาที)

---

## ⚙️ Step 3: Setup โปรเจกต์ (10 นาที)

### 3.1 ติดตั้ง Wrangler (CLI ของ Cloudflare)

```bash
npm install -g wrangler
wrangler login
```
จะเปิด browser ให้ login Cloudflare

### 3.2 Clone หรือสร้างโปรเจกต์

```bash
# สร้างโฟลเดอร์
mkdir ai-news-bot && cd ai-news-bot

# คัดลอกไฟล์ทั้งหมดในโปรเจกต์นี้มาวางในโฟลเดอร์
# (wrangler.toml, package.json, src/index.js)

npm install
```

### 3.3 สร้าง KV Namespace (สำหรับเก็บข่าวที่เคยส่ง)

```bash
wrangler kv namespace create SEEN_NEWS
```

จะได้ output ประมาณนี้:
```
🌀 Creating namespace with title "ai-news-bot-SEEN_NEWS"
✨ Success!
Add the following to your configuration file:
[[kv_namespaces]]
binding = "SEEN_NEWS"
id = "abc123def456..."
```

**copy `id` มาใส่ใน `wrangler.toml`** แทนที่ `YOUR_KV_NAMESPACE_ID_HERE`

### 3.4 ตั้งค่า Secrets

```bash
wrangler secret put GEMINI_API_KEY
# paste Gemini API key ที่ copy มาจาก Step 2

wrangler secret put DISCORD_WEBHOOK_URL
# paste Discord webhook URL ที่ copy มาจาก Step 1
```

---

## 🚢 Step 4: Deploy

```bash
wrangler deploy
```

จะได้ URL ประมาณ:
```
https://ai-news-bot.YOUR_USERNAME.workers.dev
```

---

## ✅ Step 5: ทดสอบ

### ทดสอบรันทันที (ไม่ต้องรอ cron):

```bash
curl https://ai-news-bot.YOUR_USERNAME.workers.dev/run
```

ภายใน 30-60 วินาที คุณจะได้รับข้อความใน Discord channel

### ดู logs:

```bash
wrangler tail
```

---

## 📅 ตารางการทำงาน

แอปจะทำงานอัตโนมัติ **ทุกต้นชั่วโมง** (XX:00 ทุกชั่วโมง, 24 ครั้ง/วัน)

ถ้าอยากเปลี่ยนความถี่ → แก้ใน `wrangler.toml`:
```toml
[triggers]
crons = ["0 * * * *"]            # ทุก 1 ชม. (ปัจจุบัน)
# crons = ["0 */3 * * *"]        # ทุก 3 ชม.
# crons = ["0 0,6,12,18 * * *"]  # วันละ 4 ครั้ง (UTC)
```

> 💡 ในแต่ละรอบ ถ้าไม่มีข่าวใหม่ bot จะไม่ส่งอะไร — ดังนั้นการรันถี่ขึ้นไม่ได้แปลว่าจะสแปม

---

## 🛠 Customize เพิ่มเติม

### เพิ่ม/ลด แหล่งข่าว
แก้ใน `wrangler.toml` ส่วน `NEWS_SOURCES`

### เปลี่ยน keywords สำหรับกรอง dev news
แก้ในไฟล์ `src/index.js` ตัวแปร `devKeywords`

### เปลี่ยนรูปแบบสรุป
แก้ใน `index.js` ฟังก์ชัน `summarizeWithGemini()` ตัวแปร `prompt`

### ใช้ Gemini 2.5 Flash แทน 2.0 (ฉลาดขึ้น, ยังฟรีอยู่)
แก้ใน `index.js`:
```js
const model = 'gemini-2.5-flash';
```

---

## 💰 ประมาณค่าใช้จ่าย

| Item | ปริมาณ | ค่าใช้จ่าย |
|------|--------|-----------|
| Cloudflare Workers | 24 รัน/วัน | **ฟรี** (limit 100k/วัน) |
| Cloudflare KV | < 1MB | **ฟรี** |
| Discord Webhook | unlimited | **ฟรี** |
| Gemini Flash API | 24 รอบ/วัน × 30 = 720 req/เดือน | **ฟรี** (free tier 1,500/วัน) |

**รวม: 0 บาท/เดือน** ✨

---

## 🐛 Troubleshooting

**ไม่ได้รับข้อความ**:
1. เช็คว่า Webhook URL ถูกต้อง (ต้องขึ้นต้นด้วย `https://discord.com/api/webhooks/`)
2. ตรวจว่ายังไม่ได้ลบ webhook ทิ้งจากใน Discord (Edit Channel → Integrations → Webhooks)
3. เช็ค notification ในมือถือว่าไม่ได้ mute server/channel นั้นไว้
4. ดู logs: `wrangler tail`

**Error 400/403 จาก Gemini**:
- API key ผิด หรือ key ถูก disable
- ลองสร้าง key ใหม่ที่ aistudio.google.com

**Error 429 จาก Gemini**:
- ยิงเกิน rate limit (15 req/นาที, 1,500 req/วัน)
- เคสปกติไม่น่าเกิด เพราะเรายิงแค่ 4 ครั้ง/วัน

**ไม่มีข่าวใหม่**:
- เป็นเรื่องปกติถ้ายังไม่มีข่าวใหม่ในรอบ 6 ชั่วโมง
- ถ้าครั้งแรกที่รัน ข่าวเก่าทั้งหมดจะถูก mark ว่าเห็นแล้ว

**ตรวจสอบสถานะ**:
- Cloudflare Dashboard → Workers & Pages → ai-news-bot → Logs
