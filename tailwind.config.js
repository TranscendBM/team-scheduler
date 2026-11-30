/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      // 字級規範(html 根字級 18px)：
      //   頁面標題 text-2xl(27px)、區塊/卡片標題 text-base(18px)＋粗體、內文 text-sm(15.75px)、
      //   次要資訊/標籤 text-xs(13.5px = 10pt)。全站文字不得小於 10pt，
      //   只有「附註」可用 text-note(12px = 9pt)。
      fontSize: {
        note: ['12px', { lineHeight: '1.5' }],
      },
      colors: {
        tradeshow: '#3B82F6',
        event: '#F97316',
        award: '#10B981',
      },
    },
  },
  plugins: [],
}
