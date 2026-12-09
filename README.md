# 匿名茶水間：All You Can Ask（即時多人版）

Node.js（Express + WebSocket）後端 ＋ React + Tailwind 前端。任何人用手機打開連結就能玩，不需要登入任何帳號。

## 功能

- 同仁：匿名提問（100 字內、分類標籤）、＋1 同問（每人每題一次）、依最熱門／最新排序
- 主持人：用專屬網址進入，可刪除不當問題、一鍵 AI 統整、逐題揭曉（全場手機與大螢幕同步翻牌）、清空問題
- 大螢幕：累積提問數、總＋1 數、目前在線人數、加入用 QR code、隨機輪播匿名氣泡（開 `/#board` 直接進入此分頁）
- 內建 8 筆銀行／數位金融跨單位交流模擬提問

## 本機執行

```bash
npm install
HOST_KEY=myhostkey npm start      # Windows PowerShell：$env:HOST_KEY="myhostkey"; npm start
```

- 同仁網址：http://localhost:3000/
- 主持人網址：http://localhost:3000/host=myhostkey

## 部署到 Render（免費方案）

1. 把整個資料夾推到一個 GitHub 儲存庫（`node_modules`、`data.json` 已在 `.gitignore`）。
2. Render 後台：New → **Web Service** → 選這個儲存庫。
   - Runtime：Node
   - Build Command：`npm install`
   - Start Command：`npm start`
   - Instance Type：Free
   - Environment：新增 `HOST_KEY`，值自訂（建議只用英數字，例如 `pantry2026host`）
   （也可以用儲存庫裡的 `render.yaml` 以 Blueprint 方式建立）
3. 部署完成後得到網址 `https://xxxx.onrender.com`：
   - 發給同仁／投影 QR code：`https://xxxx.onrender.com/`
   - 主持人自用（不要外流）：`https://xxxx.onrender.com/host=<你的HOST_KEY>`
   - 大螢幕建議用主持人帳號開：`https://xxxx.onrender.com/host=<你的HOST_KEY>#board`

## 容量（200 人同時使用）

本機實測：250 條 WebSocket 同時連線，每人同時提問 1 題並對 5 個題目各 +1（共 1,250 票），票數全部正確、所有畫面與主持人一致，約 0.3 秒內完成；主持人翻牌 0.3 秒內同步到 250 人；伺服器記憶體約 73 MB。廣播有 0.2 秒合併機制，且共用內容只序列化一次，節省 CPU。
這是在本機環境量測；Render 免費方案的 CPU 與網路較弱，實際速度會慢一些，建議活動前找 10～20 人實測一次。

## 活動當天注意事項

- **冷啟動**：Render 免費方案的服務閒置一段時間會休眠，再次連線時需等待約一分鐘喚醒。請在活動前 10～15 分鐘先自己打開網址暖機，並在活動期間保持有人連線。實際規則以 Render 官方文件為準。
- **資料不一定保留**：資料存在記憶體，並寫入 `data.json`；免費方案的磁碟是暫時性的，服務重啟、重新部署或休眠後重啟都可能讓資料回到預設的 8 筆。活動前不要隨意重新部署；若需要資料永久保存，要改接外部資料庫（可再請我改）。
- **只能單一執行個體**：狀態在記憶體中，請不要把服務擴充成多個 instance。
- **匿名性**：頁面不顯示提問者。瀏覽器會產生隨機識別碼（存在本機 localStorage）用於防止重複投票，伺服器不記錄 IP，也不把識別碼寫入問題資料；投票紀錄（識別碼對應題目）會存在伺服器資料中。
- **防濫用**：每人 3 秒內只能提問一次、最多 10 題；每個連線有訊息頻率上限；問題牆上限 500 題；不雅字眼會被「＊」遮蔽。
- **主持人金鑰**：知道 `/host=金鑰` 網址的人就是主持人。未設定 `HOST_KEY` 時，伺服器每次啟動會產生隨機金鑰並印在日誌裡（重啟後會變）。
- 前端函式庫（React、Tailwind、Babel、QR code）從 cdnjs／Tailwind CDN 載入，手機需要能連到這些網站。

## 專案結構

```
server.js        後端（HTTP + WebSocket + AI 統整邏輯）
public/index.html 前端單頁（React + Tailwind）
render.yaml      Render Blueprint 設定
package.json
```

## 關於「AI 統整」

目前是伺服器端以關鍵字規則做語意歸類，熱度 = 提問數 × 3 ＋ 總＋1 票數，沒有呼叫真正的 AI 模型。若要接 LLM（例如 Claude API），可在 `server.js` 的 `analyze()` 改成呼叫 API，並把 API 金鑰放在 Render 的環境變數中（不要寫進前端）。
