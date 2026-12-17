# Image-obfuscation-tool

**基于希尔伯特曲线的纯前端图像混淆/解混淆工具**

![GitHub Stars](https://img.shields.io/github/stars/cnpxs1/Image-obfuscation-tool?style=flat-square) ![GitHub Forks](https://img.shields.io/github/forks/cnpxs1/Image-obfuscation-tool?style=flat-square) ![License](https://img.shields.io/github/license/cnpxs1/Image-obfuscation-tool?style=flat-square) ![Commits](https://img.shields.io/github/commit-activity/y/cnpxs1/Image-obfuscation-tool?style=flat-square&label=Total%20Commits) ![HTML](https://img.shields.io/badge/language-HTML%20%2B%20Native%20JS-orange?style=flat-square)

---

## 📖 项目简介

Image-obfuscation-tool 是一款**纯前端运行**的图像工具，依托**希尔伯特空间填充曲线**算法实现像素级有序混淆与无损解混淆，全程无需后端服务器、无需上传图片至云端，所有像素运算在浏览器本地完成，彻底保障用户图片隐私安全。

工具主打开箱即用、极简交互，支持单张/批量图片拖拽上传、多格式导出、一键混淆/解混淆，核心优势是保留像素空间关联性，还原无失真、无画质损耗，适用于图像隐私脱敏、算法教学演示、像素艺术预处理、敏感图片临时加密等场景，无需安装环境，打开即用。

---

## 🧠 开发说明

**声明**：本项目核心代码***使用AI完成开发***，全程仅用于技术学习、算法验证与开源交流，无任何商业牟利、侵权违规用途，代码逻辑公开透明，符合开源社区合规规范。

---

## ✨ 核心特性

- **纯前端零依赖**：仅由HTML+原生JavaScript编写，无框架依赖，单文件设计，双击即可运行，无需部署、无需配置环境

- **希尔伯特曲线算法**：采用空间填充分形曲线实现像素映射，有序打乱像素排布，混淆后保留图像空间结构，还原过程无像素丢失、无画质衰减

- **批量高效处理**：支持多张图片同时拖拽上传，支持批量混淆、批量解混淆、批量导出，大幅提升多图处理效率

- **本地隐私优先**：图片数据仅在用户浏览器本地缓存运算，全程不上传任何服务器，关闭页面后缓存自动清除，杜绝隐私泄露

- **多 格 式 兼 容**：支持JPG、JPEG、PNG、WebP等主流图片格式导入，保留PNG透明通道，导出可自选格式，适配各类使用需求

- **极简零门槛操作**：可视化拖拽上传、一键功能触发、实时效果预览，无需专业技术基础，新手可快速上手操作

- **跨浏览器适配**：兼容Chrome、Edge、Firefox、Safari等现代主流浏览器，响应式布局适配电脑端，加载速度快、运行稳定

---

## 🚀 快速开始

### 一、本地部署（推荐）
若需模拟生产环境或解决部分浏览器的跨域限制，可使用 Python 或 Node.js 启动本地服务器：
- **Python:** 安装 `python` 后，在根目录执行 `python -m http.server 8080` 或直接运行 [server.py](server.py)
- **Node.js:** 安装 `Node.js` 后，在根目录执行 `npx http-server -p 8080`
- 随后在浏览器访问 `http://localhost:8080`或`http://127.0.0.1:8080`

### 二、直接打开（简单）
1. 克隆仓库至本地：`git clone https://github.com/cnpxs1/Image-obfuscation-tool.git`
2. 进入项目根目录，找到核心入口文件 **index.html**
3. 双击文件，使用任意现代浏览器打开即可使用

### 三、在线预览（GitHub Pages）
直接访问在线地址：<https://cnpxs1.github.io/Image-obfuscation-tool/>

**温馨提示**：工具不兼容 IE 等老旧浏览器；处理 4K 及以上超大分辨率图片时，处理速度受设备 CPU/内存性能影响，请耐心等待运算完成。

---

## 📝 详细使用教程

### 1. 图片上传

- 直接选择/拖拽多张图片至浏览器上传区域
- 打包为 zip 后上传

### 2. 图像混淆操作

1. 图片加载完成后，预览区展示原始清晰图像

2. 点击界面【混淆图像】按钮，工具自动调用希尔伯特曲线算法打乱像素

3. 等待运算完成，预览区实时展示混淆后的视觉效果，可直观查看混淆程度

### 3. 图像解混淆操作

1. 上传**本工具生成的混淆图片**（第三方混淆图片不支持还原）

2. 点击【解混淆】按钮，工具逆向执行像素映射逻辑，快速还原原图

3. 解混淆完成后预览区展示原始清晰图像，像素、画质、透明度均无损耗

### 4. 导出与保存

混淆或解混淆操作完成后，点击【保存】按钮，选择保存格式与路径，即可将处理后的图片下载至本地，支持单张导出、批量导出、打包为zip下载。

---

## 🔬 核心技术原理

本工具基于**希尔伯特空间填充曲线**实现图像混淆与还原，算法逻辑如下：

- **曲 线 特 性**：希尔伯特曲线是连续分形曲线，可将二维平面像素坐标有序映射为一维序列，填满整个图像空间，兼顾连续性与空间关联性

- **混 淆 逻 辑**：遍历图像像素，按照希尔伯特曲线的路径顺序重新排布像素位置，实现视觉上的模糊混淆，并非随机打散像素

- **解混淆逻辑**：逆向读取希尔伯特曲线的映射关系，将混淆后的一维像素序列还原为原始二维坐标，实现百分百无损还原

- **算 法 优 势**：相比随机像素混淆、简单分块打乱，该算法还原精度更高、运算效率更快，且混淆效果可控，适合轻量化隐私处理场景

---

## 📂 项目文件结构

```plaintext
Image-obfuscation-tool/
├── index.html            # 核心主文件，集成UI界面、算法逻辑、功能交互
├── server.py             # Gzip 压缩本地静态服务（Python）
├── sw.js                 # Service Worker，PWA离线缓存服务
├── manifest.json         # PWA应用清单，定义应用名称、图标、主题
├── favicon.svg           # 网站图标（SVG格式，CC BY-NC-SA 4.0 素材）
├── README.md             # 项目说明文档
├── LICENSE               # MIT开源许可证文件（源代码与文档）
├── LICENSE-FAVICON.md    # Favicon 素材的 CC BY-NC-SA 4.0 协议说明
├── LICENSE-CC-BY-NC-SA-4.0 # CC BY-NC-SA 4.0 协议全文
├── .gitignore            # Git忽略规则配置
├── assets/               # 第三方静态资源
│   ├── viewerjs/         # viewer.js静态资源
│   ├── fflate/           # fflate静态资源
│   └── irojs/            # iro.js静态资源
└── img/                  # 图标素材（img/icons/favicon 为 CC BY-NC-SA 4.0 素材）
    ├── placeholder.svg   # 图片占位图
    ├── img-error.svg     # 图片加载失败占位图
    └── icons/            # SVG图标资源目录
        ├── close.svg     # 关闭
        ├── error.svg     # 错误
        ├── grid.svg      # 网格模式
        ├── info.svg      # 信息
        ├── list.svg      # 列表模式
        ├── refresh.svg   # 刷新
        ├── settings.svg  # 设置
        ├── warn.svg      # 警告
        └── favicon/      # 网站图标（Favicon）
            ├── RGB/      # 标准色域图标
            ├── RGBA/     # 透明通道图标
            └── PWA/      # PWA可安装图标

```

---

## ⚠️ 注意事项

- 仅支持还原**本工具生成的混淆图片**，第三方加密/混淆图片无法保证还原效果

- 带透明背景的 PNG 及 WebP 格式，混淆与还原过程中支持保留 Alpha 透明度通道

- 超大分辨率图片（单图＞8K）建议拆分处理，避免浏览器内存占用过高

- 工具仅为本地运算工具，关闭浏览器页面后，未导出的图片缓存会自动清除

- 建议在正规现代浏览器中使用，避免影响功能运行

## 📜 免责声明

本工具仅供**技术交流、学习研究、个人隐私临时处理**使用，**严禁用于违法违规、商业侵权、隐私窃取、恶意篡改**等不正当场景。

使用者需自行承担因违规使用本工具所产生的全部法律责任，项目作者不承担任何连带责任。

---

## 📄 开源许可证

本项目采用 **MIT License** 开源协议，允许个人/企业免费使用、修改、分发源码，使用时需保留原作者版权声明，详情查看 [LICENSE](LICENSE) 文件。

**Favicon 素材除外**：根目录的 `favicon.svg` 以及 `img/icons/favicon/` 目录下的全部文件（包括 `PWA/`、`RGB/`、`RGBA/` 下的 PNG、ICO、SVG 变体）采用 **CC BY-NC-SA 4.0**（Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International，知识共享署名-非商业性使用-相同方式共享 4.0 国际）协议授权。您可以在遵守以下条款的前提下共享和演绎这些素材：

- **署名（BY）**：需给出适当的署名、提供协议链接，并说明是否作出了修改
- **非商业性使用（NC）**：不得将素材用于商业目的
- **相同方式共享（SA）**：若修改素材或以其为基础进行创作，须以相同协议分发

详情查看 [LICENSE-FAVICON.md](LICENSE-FAVICON.md) 与 [CC BY-NC-SA 4.0 协议全文](LICENSE-CC-BY-NC-SA-4.0)。除根目录的 `favicon.svg` 与 `img/icons/favicon/` 外，项目源代码、文档以及 `img/icons/` 下的其他图标仍遵循 MIT License。

---

## 📦第三方依赖
### 本项目使用以下开源库：
- [ViewerJS](https://github.com/fengyuanchen/viewerjs) - 实现图片预览功能，基于 **MIT** 协议开源
- [fflate](https://github.com/101arrowz/fflate) - 8kB 超小体积，实现高性能 ZIP 压缩与解压缩，基于 **MIT** 协议开源
- [iro.js](https://github.com/jaames/iro.js) - 模块化、注重设计的JavaScript色彩选择器小部件，基于 **MPL 2.0** 协议开源
