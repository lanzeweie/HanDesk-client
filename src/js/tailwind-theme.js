/* Tailwind Play CDN 的主题配置：从 index.html 的内联 script 挪出来，
   内联脚本会把整份 CSP 逼成 'unsafe-inline'，而 CSP 恰恰是这里唯一的防线。
   必须在 cdn.tailwindcss.com 之后加载：赋值就会触发重新生成样式。 */
tailwind.config = {
    theme: {
        extend: {
            fontFamily: {
                sans: ['Inter', '-apple-system', 'BlinkMacSystemFont', 'PingFang SC', 'MiSans', 'Microsoft YaHei', 'sans-serif'],
            },
            colors: {
                miBg: '#F5F6F8',
                miCard: '#FFFFFF',
                miBorder: '#EAECEF',
                miBlue: '#0D84FF',
                miOrange: '#FF6900',
                miGreen: '#00B578',
                miTextMain: '#191B1F',
                miTextSub: '#868C98',
            },
            boxShadow: {
                'mi-card': '0 4px 20px rgba(0, 0, 0, 0.032)',
                'mi-float': '0 8px 28px rgba(15, 23, 42, 0.08)',
                'trackpad-glass': 'inset 0 1px 1px rgba(255, 255, 255, 0.95), inset 0 -2px 8px rgba(15, 23, 42, 0.03)',
            }
        }
    }
}
