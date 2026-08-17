# dsh-plugin-desktop-pet — DSH Web 桌宠插件

模型开始输出时，一只像素小骑士桌宠会在页面右下角：

**等待 → 变身（持续 2 秒）→ 保持奔跑 → 输出结束回到等待**

| 状态 | 帧 | 动画 |
|------|----|------|
| 等待 | `frame-idle.png`（左帧） | 缓慢呼吸浮动 |
| 变身 | `frame-transform.png`（中帧，能量粒子） | 2 秒金辉 + 微微放大再缩回原尺寸 |
| 奔跑 | `frame-run.png`（右帧，速度线） | 快速起伏奔跑循环 |

驱动信号是当前会话的 `running` 标志（`SessionListState.byId[current].running`，
即模型是否正在生成/输出）。`running` 变 true 的瞬间进入变身，2 秒后切到奔跑并
**保持奔跑直到输出结束**；中途停止会立即回到等待（变身窗口内被打断会作废，
不会迟到切到奔跑）。

## 特性

- 纯客户端插件：host 半区是空 apply，浏览器 bundle 经 `exports["./client"]` 提供
- 注册进 `shell.overlay`（AppFrame 根浮层，z-index 20，默认点击穿透）
- **大小约为浏览器视口高度的 15%**（`.dsh-pet-sprite { height: 15vh }`）
- **可收起 / 展开**：展开时右上角有「×」收起按钮；收起后变成一个小圆钮
  （🐾），点击展开；状态记在 localStorage
- 可拖拽（指针事件 + localStorage 记住位置），点击会做"戳一戳"缩放动画
- 无底部状态标签（保持画面干净）
- 尊重 `prefers-reduced-motion`

## 资源流水线

原图 `assert/ca831da71b4b38.png` 是 1536×1536 的三帧横向拼图
（每帧 512×512：等待 / 变身 / 奔跑），深海军蓝背景，右下角有水印。

1. `scripts/process-sprite.mjs` — 解码 PNG → 从四边洪水填充抠掉背景
   （只清除与背景连通且颜色接近的像素，保留角色内部的深色）→ 边界羽化
   （alpha 按与背景色的距离软过渡）→ 去掉右下角水印 → 按帧内最宽透明列缝
   裁掉跨格串色（变身光晕会渗进等待格最右，形成"白边"，已被清理）→
   按帧裁剪出内容紧致框 → 输出 `assets/frame-*.png`（RGBA，自适应行滤波压缩）
2. `scripts/embed-frames.mjs` — 把三帧转成 base64 data URL，生成
   `src/client/frames.generated.ts`
3. `scripts/build-client.mjs` — esbuild 打包客户端（externals: react /
   react/jsx-runtime / @deepseek-ai/*），包装成 DSH 模块加载器格式 →
   `lib/client.js`（`window.__ModuleLoader__.load({ id, factory })`）

## 开发

```bash
pnpm install          # 安装 esbuild / react（测试用）
npm run build         # frames 嵌入 + 打包 lib/client.js
node scripts/test-client.mjs   # 状态机渲染测试（等待→变身2s→奔跑→等待）
```

## 安装到 DSH web profile

```bash
cd ~/.dsh/profiles/web
pnpm add link:{project_path}/desktop-pet
```

`dsh plugin --profile web add …` 的 reconcile 步骤会自动把声明了
`dsh.bundle.patch` 的包加进 `dsh.profile.bundles`；插件的 `cordis.patch.yml`
负责把 `desktop-pet` 行插入 Loader 树。之后重启 `dsh web`（boot 图在启动时
组合，`/plugins/dsh-plugin-desktop-pet/client.js` 也随之提供），刷新页面即可
看到桌宠。

## License

MIT
