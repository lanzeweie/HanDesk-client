/* Tailwind 配置源：改完类名或 token 后重新生成 src/css/tailwind.css。
   生成物要一起提交，手机端不联网也能拿到样式。

   重新生成（在 HanDeck-client 目录）：
     npx --yes tailwindcss@3.4.17 -c tailwind.config.js -i tailwind.input.css -o src/css/tailwind.css --minify
   其中 tailwind.input.css 只有三行 @tailwind 指令，随仓库放在同目录。 */
module.exports = {
    content: ['./src/**/*.{html,js}'],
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
            },
        },
    },
};
