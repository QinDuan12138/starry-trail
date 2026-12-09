# 我们的足迹 · 星空地图

一个纯静态网页：解锁后，缩小时每颗星代表一个城市/区域，放大后每颗星是一个具体地点，点开看时间、地点、事件。

- **数据加密**：足迹数据和照片在本地加密后上传，口令在浏览器里解密，服务器只有密文。
- **零后端**：只需要静态托管（Cloudflare Pages / GitHub Pages），免费、自带 HTTPS。

## 目录

```
footprints/
├── footprints.json     明文数据（只留本地，永远不要上传）
├── encrypt.mjs         加密脚本（Node，无依赖）
├── photos/             可选：照片原图（只留本地）
└── site/               ← 只有这个目录要上传
    ├── index.html
    ├── app.js
    ├── style.css
    ├── data.enc        加密后的足迹数据
    ├── photos/*.enc    加密后的照片（可选）
    └── vendor/         Leaflet + Supercluster（已本地化，无 CDN）
```

## 1. 本地预览

```bash
cd site
python -m http.server 8765
```

浏览器打开 <http://127.0.0.1:8765/>。**必须用 http://localhost 打开**，直接双击 `index.html`（`file://`）会读不到 `data.enc`。

当前演示口令：`demo1234`（示例数据，换成自己的之后记得重新加密）

## 2. 换成你们自己的数据

编辑 `footprints.json`：

```json
{
  "meta": {
    "title": "我们的足迹",
    "names": ["Qin", "Siwei"],
    "togetherSince": "2023-05-20",
    "sample": false
  },
  "footprints": [
    {
      "id": "f001",
      "city": "广州",
      "place": "沙面岛",
      "lat": 23.1075,
      "lng": 113.243,
      "date": "2023-05-20",
      "title": "第一次约会",
      "desc": "写两三句话。",
      "tags": ["纪念日", "旅行"],
      "importance": 5,
      "photos": ["20230520.jpg"]
    }
  ]
}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | 唯一，随便起，不能重复 |
| `city` | 是 | 用于缩小后的聚合，填城市名 |
| `place` | 是 | 浮窗里显示的具体位置，**建议只写到区/街道，别写门牌** |
| `lat` / `lng` | 是 | WGS84 坐标（地图 App 里查到的经纬度）。数字类型，不要加引号 |
| `date` | 是 | `YYYY-MM-DD`，用于排序和「在一起第 N 天」 |
| `title` | 是 | 事件标题 |
| `desc` | 否 | 描述，支持换行 |
| `tags` | 否 | 标签数组，页面上可点击筛选 |
| `importance` | 否 | 1–5，越大星星越大越亮，默认 3 |
| `photos` | 否 | 照片文件名数组，对应 `photos/` 目录里的文件 |

改完把 `meta.sample` 改成 `false`，页面顶部的「示例数据」提示就会消失。

## 3. 加密并上传

```bash
# 坐标模糊 300 米（推荐：防止精确到门牌）
FP_PASSWORD='你们自己的口令' node encrypt.mjs --fuzz 300
```

口令至少 8 位，别用生日。也可以不设 `FP_PASSWORD`，脚本会提示输入。

然后把 **`site/` 目录整个上传**：

- **GitHub Pages**：见下面「3.1 GitHub Pages」详细步骤
- **Cloudflare Pages**：登录 → Workers & Pages → Create → Pages → Upload assets → 选 `site` 文件夹 → 部署。拿到一个 `xxx.pages.dev` 链接
- 国内访问为主的话，也可以放腾讯云/阿里云 OSS + CDN，静态托管同理

### 3.1 GitHub Pages 详细步骤

> 前提认知：**GitHub Pages 站点永远是公开的**。免费账号只能从公开仓库发布；Pro 可以从私有仓库发布，但网页依然全网可访问。所以隐私完全靠加密 —— `site/` 里只有密文，仓库公开也读不出内容。

**第 1 步：建仓库**

登录 GitHub → 右上角 `+` → New repository。

| 填什么 | 建议 |
|---|---|
| Repository name | 随机一点的英文名，如 `starry-trail-8f3k`，**别用 qin-siwei** |
| Visibility | **Public**（免费账号只有公开仓库能开 Pages） |
| Add a README | 不勾 |
| Description | 留空 |

**第 2 步：把代码推上去**

在 `footprints/` 目录下执行（把 `<用户名>` 和 `<仓库名>` 换成你的）：

```bash
cd footprints

# 提交身份用中性的，别用真实姓名和邮箱（提交记录是公开的）
git config user.name "starry"
git config user.email "starry@example.com"

git init
git branch -M main
git add .
git commit -m "init"
git remote add origin https://github.com/<用户名>/<仓库名>.git
git push -u origin main
```

`.gitignore` 已经配好，**`footprints.json` 和 `photos/` 不会被提交**。推完确认一下：

```bash
git ls-files | grep -E "footprints\.json|^photos/"   # 应该没有任何输出
```

有输出就说明明文进了仓库，立刻告诉我，别急着 push。

**第 3 步：打开 Pages**

仓库页面 → **Settings** → 左侧 **Pages** → Build and deployment：

- Source 选 **GitHub Actions**（仓库里已经放好 `.github/workflows/pages.yml`，它会自动只发布 `site/` 目录）

**第 4 步：等部署完成**

仓库页面 → **Actions** 标签 → 看到绿色的 ✅ 就算好了（一般 1–2 分钟）。

访问：`https://<用户名>.github.io/<仓库名>/`

> 页面里的资源全部是相对路径（`vendor/…`、`data.enc`、`photos/…`），所以放在子路径下不需要改任何东西。

**以后更新足迹**

```bash
# 1. 改 footprints.json
# 2. 重新加密
FP_PASSWORD='你们的口令' node encrypt.mjs --fuzz 300
# 3. 提交推送
git add . && git commit -m "update" && git push
```

推完等 1–2 分钟，刷新网页就生效了。口令改了的话，旧链接的访客要用新口令。

**常见问题**

- **打开是 404**：等 Actions 跑完；确认 Pages 的 Source 选的是 GitHub Actions 而不是 Deploy from a branch
- **样式全乱**：说明用了绝对路径。检查 `index.html` 里有没有以 `/` 开头的引用（应该全部是相对路径）
- **照片多了发布失败**：GitHub Pages 限制站点 1 GB、源仓库建议 1 GB 以内
- **国内访问慢**：`github.io` 在国内时好时坏。稳定的话换 Cloudflare Pages 或国内 OSS

**想绑自己的域名**：Settings → Pages → Custom domain 填域名 → 在域名服务商加一条 CNAME 指向 `<用户名>.github.io` → 勾上 Enforce HTTPS。注意域名 whois 会暴露注册人信息，记得开隐私保护。

### 3.2 不想暴露 GitHub 账号？

如果不想让这个页面和你的 GitHub 账号关联，可以注册一个**小号**专门放这个仓库。仓库公开 + 内容加密，小号本身不带任何个人信息，是最干净的做法。

## 4. 以后加照片

1. 把照片放进 `photos/`，**先压缩**（宽度 1200px 左右、JPEG 质量 80，单张 150KB 上下）。
2. 在 `footprints.json` 对应条目的 `photos` 里填文件名。
3. 重新跑加密脚本，`site/photos/` 会自动生成。

照片务必先去掉 EXIF（很多手机照片自带 GPS）。Windows 可右键 → 属性 → 详细信息 → 删除属性和信息；也可以用任意「图片去 EXIF」工具。

## 5. 隐私清单

- [ ] `footprints.json` 和 `photos/` **只留在本地**，不上传、不进 git（仓库根目录已带 `.gitignore`）
- [ ] 口令够长，且只有你们知道；**口令忘了数据就解不开了**，所以明文要留一份
- [ ] `place` 只写到区/街道
- [ ] 坐标模糊开启（`--fuzz 300`）
- [ ] 照片去 EXIF
- [ ] 链接不外传；页面已加 `noindex`，搜索引擎不会收录
- [ ] 知道一个取舍：地图瓦片来自高德，**访问者的 IP 会暴露给高德**。介意的话，页面上切到「纯星空」模式，这个模式不请求任何第三方资源。

## 6. 常见问题

**换口令？** 重新跑 `encrypt.mjs` 即可，旧密文直接覆盖。

**加密参数能改吗？** `encrypt.mjs` 里的 `ITER` 和 `app.js` 里的 `deriveKey` 保持一致就行（都用 PBKDF2-SHA256 + AES-256-GCM）。

**为什么地图是暗的？** 底图用高德标准瓦片 + CSS 反色滤镜，比找现成的暗色瓦片稳定。不想改的话把 `style.css` 里 `.tiles-dark` 那行的 `filter` 删掉就是普通亮色地图。

**坐标偏了？** 页面用的是高德 GCJ-02 坐标，已在 `app.js` 里自动从 WGS84 转换。`footprints.json` 里填 WGS84 就行。
