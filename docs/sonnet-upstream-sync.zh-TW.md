# 商籁（Sonnet）同步上游 folia-major `a82d000d`（繁中）

> 這一輪把 `packages/web/src/original-folia-visualizers/sonnet/` 同步到上游
> [`chthollyphile/folia-major`](https://github.com/chthollyphile/folia-major) 的 `a82d000d`，
> 同時保留 Echora 自己為卡頓修的那幾件事（見 `docs/sonnet-diorama-stall-diagnosis.md`）。
> 範圍：**完整同步**；**智能動感（beat FX）不啟用**（訊號恆為 0，但原始碼一併帶進來）。

---

## 1. 上游這段期間做了什麼（與 Sonnet 相關）

由新到舊：

| 上游 commit | 內容 | Echora 的處理 |
|---|---|---|
| `8b909952` / `44c38489` | 濾鏡跟著畫布解析度與抗鋸齒走 | 採用（`sonnetSceneBuilder` 的 `renderResolution`／`antialiasMode`） |
| `3b4f01a7` | 畫布解析度、抗鋸齒設定 | 部分採用：Echora 沒有全域渲染品質設定，抗鋸齒固定 `'auto'`、render scale 固定 1 |
| `0c2dd30f` | 光暈顏色只在開光暈時才解析 | 採用 |
| `7e81d33a` / `945be7d8` / `7df1b08e` | 智能動感（Beat This! on GPU），新增 `sonnetBeatFx.ts` | **原始碼帶入，不啟用**（見 §4） |
| `f4e11bc1` | lucide 圖示改為延遲載入 | 採用，接到 Echora 既有的 `utils/lucideIconResolver.ts` |
| `21957740` | 轉場濾鏡固定為整個視窗 | 採用 |
| `68e3360c` | 尚未出現的筆畫不畫 | 未採用（見 §3 `sonnetAnimatedGraphics`） |
| `2a7cd5e0` | 弧形量規修正 | 採用 |
| `62dceafd` | 改設定不再重建 WebGL context | 採用，且 Echora 範圍更大（見 §3） |
| `75804bfa` | 進度不變不重畫；鏡頭追蹤每個 shot 只算一次 | 採用（不重畫的短路移植到 Echora 的雙層版） |
| `b4bae563` | runtime 拆成 `sonnetShotFrame`／`sonnetSceneFrame`／`sonnetFrameOverlay`／`sonnetOutroBlur`／`sonnetIconTextures` | 採用 |
| `bf7d93b2` / `2d18cede` / `728d7c81` | 共用 `PixiSceneCache`、共用濾鏡頂點著色器、共用 seed hash | 採用（平放在 `original-folia-visualizers/`） |
| `66119721` | GraphicsContext 釋放修正 | 採用 |
| `c3d68918` | 色差副本移到共用圖層 | 採用 |
| `47765b2a` | 模糊開關 | 採用 |
| `1220c0eb` | 紋理解析度取 2 的冪 | 採用（Echora 原本就有 `pixiTextureBudget`） |
| `2bd643a8` | Linux 黑畫面修正（#321） | 採用（`loadPixi` 的 highp） |
| `a69dd947` | 換歌轉場＋量測 memo | 採用，對齊 Echora 的 `songCrossfade`（560 ms） |

## 2. 檔案對照

### 2.1 從上游覆蓋／新增（只改 import 路徑）

`sonnet/` 內 25 檔：`types`、`sonnetProgram`、`sonnetCredits`、`sonnetTypographyRoles`、
`sonnetTextFixedGeo`、`sonnetStaffView`、`sonnetGlyphLayout`、`sonnetGuides`、`sonnetFrameDecor`、
`sonnetBackgroundMgVariants`、`sonnetLensFilter`、`sonnetRandom`、`sonnetPixiResources`、
`sonnetGlitchFilter`、`sonnetPostProcess`、`sonnetPrintFilters`、`sonnetShotMg`、`sonnetSceneBuilder`、
`sonnetTextViewBuilder`、`sonnetBeatFx`、`sonnetFrameOverlay`、`sonnetIconTextures`、`sonnetOutroBlur`、
`sonnetSceneFrame`、`sonnetShotFrame`。

import 改寫規則：`../../../types` → `../../types`、`../pixi/*` → `../*`、
`beatFx`／`motionSignals` → `../beatFx/beatFxLive`。

共用層（`original-folia-visualizers/` 平放，每檔帶移植標頭）：

- `pixiFilterVertex.ts`、`visualizerSeedHash.ts`、`pixiProgramLinks.ts`、`pixiWebGLContext.ts`
- `pixiSceneCache.ts`（Echora 加了 `retireFar`，見 §3）
- `pixiFilterPoolCompat.ts`（更新到上游版，多了 filter stack entry 的修正）
- `colorMix.ts` 追加 `resolveGlowColorStrength`
- `beatFx/beatFxLive.ts`：**Echora 自己的替身**，全部回傳 false／null／0（見 §4）

### 2.2 以上游為底、Echora 改寫

- `createSonnetPixiRuntime.ts`：以上游 `SonnetPixiRuntime`（`swapSong`、staged scene、cover、
  `PixiSceneCache`、`linkPixiPrograms`、`makePixiContext`）為底，加上 §3 的差異。
- `VisualizerSonnet.tsx`：改用上游的 `useVisualizerSongCommit`（`readyGraceMs: 3000`）決定「畫面上是哪首歌」，
  換歌交給 `swapSong`；保留 Echora 的自適應效能分級。
- `sonnetTextViewBuilder.ts`：上游版，但 `measureText` 改用 Echora `sonnetTypographyLayout` 的 memo 版本。
- `sonnetShotFrame.ts`：上游版，多一個 `decorativeGlyphEffects` 開關（光暈、色差、殘影），由效能分級控制。
- `sonnetIcons.ts`：保留 Echora 版（逐檔載入 lucide），補上 `loadSonnetIconNames` 與 `Flower` 後備圖示，
  讓上游的 `sonnetIconTextures` 可以直接接上。
- `sonnetAnimatedGraphics.ts`：保留 Echora 的雙層版（完成的指令留在靜態層，只重播還在畫的尾段），
  加上上游 `75804bfa` 的「進度不變就不重畫」短路。

### 2.3 保留 Echora 版（未覆蓋）

`sonnetMotion`（鏡頭焦點平滑視窗 0.18 s、依距離淡出的混合）、`sonnetSemantic`、`sonnetTypographyLayout`
（量測 memo）、`tuning.ts`（`defineVisualizerTuning` 介接）、`SonnetSettingsPanel`／`SonnetSettingsControls`
（`VisualizerPresetGroup`）、`songHandover.ts`、`entry.tsx`。

**沒有移植的上游部分**：設定套件（settings kit）、`useFirstFrameDrawn`、`entry.tsx` 的 `foliumTunables`
（Echora 沒有 Folium mod 系統；runtime 的 `modulation` 一律傳空物件，也就是每個倍率都是 1）。

## 3. Echora 在上游 runtime 之上的差異

詳細註解在 `createSonnetPixiRuntime.ts` 檔頭。

1. **`setLayoutInputs`**：字級倍率、靜態模式、透明背景在現有 context 上套用（重建場景），
   不放進 host 的 rebuild key，所以改這些不會讓畫布空白等非同步重建。
2. **`setTuning` 就地套用 `textureResolution`、`showOnlyText`、`showBackgroundDecor`**（renderer resize＋
   重新取得圖示紋理，以 `iconGeneration` 防止舊請求覆蓋新結果）。自適應分級會降 `textureResolution`，
   以前那裡重建 WebGL 正是卡頓迴圈的起點（`docs/sonnet-diorama-stall-diagnosis.md`）。
3. **`setPerformanceTier`**：ticker 上限 30／45／60 fps，`decorativeGlyphEffects` 只在 `full` 開。
   `VisualizerSonnet` 照舊用 `useLatchedStageTier` 與 `resolveCompactSonnetTuning`。
4. **段落切換時被淘汰的場景先 retire，之後每個閒置幀釋放一個**（`PixiSceneCache.retireFar`），
   而不是在剛建好新場景的那一幀一起 destroy。每幀最多做一件貴事：drain 一個 retired，或建一個鄰居場景。
5. **stageProbe**：`sonnet.sceneBuild`、`sonnet.renderFrame`、`sonnet.scene.hit`、`sonnet.scene.pruned`、
   `sonnet.resize`、`sonnet.setTuning`、`sonnet.handover`，`?stageProbe=1` 照樣量得到。
6. **rebuild key** 只有 `[audioBands, audioPower, currentTime, antialias]`；`antialias` 由
   `postProcessEnabled` 決定（後製開著時場景畫進濾鏡自己的多重取樣目標，畫布不需要 MSAA）。
7. 換歌溶解時間沿用 `SONNET_SONG_SWAP_MS`（= `playback/songCrossfade.ts` 的 560 ms），和播放器的交叉淡化同步。

## 4. 智能動感（beat FX）

上游的智能動感需要原始音訊（在 GPU 上跑 Beat This!）。Echora 的來源是 Spotify／YouTube，拿不到原始 PCM，
所以這輪**不啟用**：

- `sonnetBeatFx.ts` 原樣帶入，方便日後接上。
- 它 import 的 `beatFx`／`motionSignals` 指到 `beatFx/beatFxLive.ts`，一律回傳「沒有訊號」
  （`SMART_BEAT_AVAILABLE = false`、旋轉方向 1、其餘 false／null／0）。
- runtime 建立時固定 `smartBeatEnabled: false`。

日後若有本機音訊來源，只要換掉 `beatFxLive.ts` 的實作並把 `smartBeatEnabled` 接到設定即可。

## 5. 相依套件

- `pixi.js` `^8.14`（實際解析 8.19.0）→ **`~8.21.0`**。上游 `pixiProgramLinks`／`makePixiContext`／
  `pixiFilterPoolCompat` 都是針對 8.21.0 寫的（版本不符時自動不作用），所以釘在 8.21.x。
- `@chenglou/pretext` `0.0.8` → **`^0.0.9`**。

## 6. 型別檢查與測試

- Sonnet 以前沒有被型別檢查過。新增 `packages/web/tsconfig.sonnet.json`（只對 sonnet 關掉
  `noUnusedLocals`／`noUnusedParameters`，避免為了未使用變數去改上游檔案），
  `scripts/check-visualizer-types.mjs` 改為檢查 `tsconfig.visualizers.json` 與 `tsconfig.sonnet.json` 兩個專案，
  `KNOWN_DEBT` 為空。
- 上游 `test/unit/visualizer/sonnet*.test.ts` 移植到 `sonnet/__upstream_tests__/`（只改 import 路徑），
  例外：
  - `sonnetSettings.test.ts`：未移植（Echora 沒有上游設定套件）。
  - `sonnetAnimatedGraphics.test.ts`：上游假設單一 Graphics，改寫為 `sonnet/sonnetAnimatedGraphics.test.ts`，
    針對 Echora 的雙層版驗證「進度不變不重畫」。
  - `sonnetIcons.test.ts`：Echora 的 `buildSonnetIconDataUrl` 是 async，兩個繪圖案例改成 await。
  - `sonnetMotion.test.ts`：拿掉兩個鎖定上游平滑常數的鏡頭焦點案例，Echora 的行為由 `sonnet/sonnetMotion.test.ts` 鎖定。
- 另外移植上游 `pixiFilterPoolCompat.test.ts`（8.21 下這個 shim 生效了）。
- Echora 原有測試全部保留。

## 7. 下次同步怎麼做

1. `git clone --depth 1 https://github.com/chthollyphile/folia-major.git /tmp/folia-major`
2. `git log a82d000d..HEAD -- src/components/visualizer/sonnet src/components/visualizer/pixi` 看變了什麼。
3. §2.1 的檔案可以直接覆蓋再套 import 改寫規則；§2.2 的檔案要手動合併；§2.3 的檔案照舊保留。
4. 跑 `node scripts/check-visualizer-types.mjs`、`vitest run`、`pnpm run build`、
   `vitest run --config vitest.bench.config.ts`（`sonnetCompile`，預算 90 ms）。
