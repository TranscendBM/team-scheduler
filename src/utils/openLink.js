// 首頁連到「單筆」的網址：在頁面網址後面加 ?open=<id>，目的頁會直接打開(或定位標示)那一筆，見 utils/useOpenSync.js。
// 沒有 id 就只連到列表頁。連結本身不帶任何資料，能不能看到那一筆仍由目的頁的查詢與 Firestore 規則決定。
export const withOpen = (path, id) => (id ? `${path}?open=${encodeURIComponent(id)}` : path)
