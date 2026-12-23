<p align="center">
  <img src="public/logo.png" width="112" alt="Aleph logo">
</p>

<h1 align="center">Aleph</h1>

<p align="center">An ad-free viewer for Windows that opens just about anything</p>

<p align="center">
  <a href="README.md">한국어</a> ·
  <a href="LICENSE">MPL-2.0</a>
</p>

---

Photos, videos, music, PDFs, Office and Hangul documents, Markdown, code, fonts and 3D models.
Double-click a file in File Explorer and it opens in one app.

The name comes from Borges' short story "The Aleph": a single point in which you can see everything in the world.

## Promises

- **No ads.** Not now, not later.
- **No telemetry.** Nothing leaves your PC.
- **Works offline.** Everything is processed locally.
- **Free.**

## What it opens

| Type | Formats |
|---|---|
| Images | JPG, PNG, GIF, WebP, AVIF, SVG, BMP, ICO, TIFF, TGA, DDS, HDR, EXR, QOI, plus HEIC, JXL, PSD and camera RAW through Windows codecs |
| Video | MP4, MKV, WebM, MOV, AVI, WMV, FLV, MPG, TS/M2TS and more |
| Audio | MP3, FLAC, WAV, OGG, Opus, M4A, AAC, WMA, AIFF, with a waveform |
| Documents | PDF, Word (DOCX), Excel (XLSX, XLS, ODS), PowerPoint (PPTX), EPUB, Hangul (HWPX; HWP body text) |
| Tables | CSV and TSV as a table, with sorting and cell, row and column editing |
| Web and text | HTML (with a source view), Markdown, plain text with encoding detection |
| Code | Syntax highlighting for Rust, Python, C/C++, JavaScript and many more, with in-place editing |
| Fonts | TTF, OTF, WOFF, WOFF2, TTC previews |
| 3D models | GLB, glTF, OBJ, STL, PLY, FBX, 3MF, DAE |
| Archives | Browse ZIP, 7Z, TAR and CBZ like folders, without extracting |

## Features

- **Explorer-like layout.** Browse with a folder tree and thumbnail grid, open anything, and step to the next or previous file.
- **Fast thumbnails.** Reuses File Explorer's thumbnail cache and codecs.
- **Photo editing.** Rotate, flip, resize and convert. When you overwrite, the original goes to the Recycle Bin.
- **Photo details.** EXIF data and GPS location.
- **Explorer integration.** File associations and an "Open with Aleph" context menu.
- **9 languages.** Korean, English, Japanese, Simplified Chinese, Traditional Chinese, Spanish, French, German and Vietnamese.

## Install

Download `Aleph_x.y.z_x64-setup.exe` from [Releases](https://github.com/kim-jeongmo/aleph/releases) and run it.

- These are development previews. The stable version is planned for the Microsoft Store.
- The installer isn't digitally signed, so **"Windows protected your PC"** appears. Select **More info → Run anyway** to install.
- After installing, pick the file types to open with Aleph in **Settings → File associations**. For types that already have a default app, choose Aleph in Windows Settings under Default apps.

## Build

You need:
- Windows 10 or 11
- [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) with **Desktop development with C++** (the Rust installer offers to install it)
- [Rust](https://rustup.rs) 1.90+
- [Node.js](https://nodejs.org) 20+
- WebView2 (included with Windows 11)

Open a new terminal after installing so `cargo` is found. The first build takes 10–20 minutes.

```
npm install
npm run tauri dev        # run in development mode
npm run tauri build      # build installers (src-tauri/target/release/bundle)
```

If `libmpv-2.dll` sits next to the executable, videos play through mpv (FFmpeg); otherwise the built-in web player is used.

Project layout and development notes (in Korean) are in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Built with

[Rust](https://www.rust-lang.org) + [Tauri 2](https://tauri.app) and framework-free TypeScript.
Third-party components and their licenses are listed in the app under **About → Open source licenses** and in [THIRD_PARTY_NOTICES.txt](src-tauri/THIRD_PARTY_NOTICES.txt).

## License

[Mozilla Public License 2.0](LICENSE).
You may use, modify and redistribute Aleph freely. If you distribute modified versions of Aleph's files, you must publish the source of those files under the same license.
