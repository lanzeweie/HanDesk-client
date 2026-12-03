/* Tailwind 配置源：改完类名或 token 后重新生成 src/css/tailwind.css。
   生成物要一起提交，手机端不联网也能拿到样式。

   重新生成（在 HanDeck-client 目录）：
     npx --yes tailwindcss@3.4.17 -c tailwind.config.js -i tailwind.input.css -o src/css/tailwind.css --minify
   其中 tailwind.input.css 只有三行 @tailwind 指令，随仓库放在同目录。

   颜色不写死 hex：全部指向 src/css/theme.css 里的 CSS 变量（浅色/深色两套）。
   必须保留 <alpha-value>，否则 border-miBorder/80 这类透明度修饰符会静默失效。 */
module.exports = {
    content: ['./src/**/*.{html,js}'],
    theme: {
        extend: {
            fontFamily: {
                sans: ['Inter', '-apple-system', 'BlinkMacSystemFont', 'PingFang SC', 'MiSans', 'Microsoft YaHei', 'sans-serif'],
            },
            colors: {
                // 表面
                miBg: 'rgb(var(--mi-bg) / <alpha-value>)',
                miCard: 'rgb(var(--mi-card) / <alpha-value>)',
                miBorder: 'rgb(var(--mi-border) / <alpha-value>)',
                miFill: 'rgb(var(--mi-fill) / <alpha-value>)',
                miFillSoft: 'rgb(var(--mi-fill-soft) / <alpha-value>)',
                miMute: 'rgb(var(--mi-mute) / <alpha-value>)',
                miHover: 'rgb(var(--mi-hover) / <alpha-value>)',
                // 文字
                miTextMain: 'rgb(var(--mi-text-main) / <alpha-value>)',
                miTextSub: 'rgb(var(--mi-text-sub) / <alpha-value>)',
                miTextFaint: 'rgb(var(--mi-text-faint) / <alpha-value>)',
                // 强调
                miBlue: 'rgb(var(--mi-blue) / <alpha-value>)',
                miOrange: 'rgb(var(--mi-orange) / <alpha-value>)',
                miGreen: 'rgb(var(--mi-green) / <alpha-value>)',
                miRed: 'rgb(var(--mi-red) / <alpha-value>)',
                miRedSolid: 'rgb(var(--mi-red-solid) / <alpha-value>)',
                // 铺底（状态底色）
                miBlueSoft: 'rgb(var(--mi-blue-soft) / <alpha-value>)',
                miOrangeSoft: 'rgb(var(--mi-orange-soft) / <alpha-value>)',
                miGreenSoft: 'rgb(var(--mi-green-soft) / <alpha-value>)',
                miRedSoft: 'rgb(var(--mi-red-soft) / <alpha-value>)',
                // 反色实心
                miSolid: 'rgb(var(--mi-solid) / <alpha-value>)',
                miSolidText: 'rgb(var(--mi-solid-text) / <alpha-value>)',
            },
            boxShadow: {
                'mi-card': 'var(--shadow-mi-card)',
                'mi-float': 'var(--shadow-mi-float)',
                'trackpad-glass': 'var(--shadow-mi-glass)',
            },
        },
    },
};
