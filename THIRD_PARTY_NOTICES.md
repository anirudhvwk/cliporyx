# Third-Party Notices

Cliporyx is released under the [MIT License](LICENSE) (`Copyright (c) 2026 Cliporyx`).  
This file records third-party models, runtime dependencies, and upstream open-source components selectively adapted or referenced in this repository (`https://github.com/anirudhvwk/cliporyx`).

No code, strings, constants, or assets were taken from unlicensed repositories (including `Brettillian123/clipforge`), and no unsafe shell scripts (such as `Kal-Aster/auto-captions/run.sh`) or external media/fonts are bundled.

---

## 1. Local AI Model Weights (Downloaded Optional on First Run; Not Bundled in Git)

### Face Detection YuNet (`face_detection_yunet_2023mar.onnx`)
- **Repository:** `https://github.com/opencv/opencv_zoo`
- **Pinned Source Commit:** `48b10fa505aeb51fbd127fc60a5c660040e823b7` (`models/face_detection_yunet/`)
- **Pinned File SHA-256:** `8f2383e4dd3cfbb4553ea8718107fc04557558f74383015f441965be30a5a68f` (`232,589 bytes`)
- **License:** MIT License (Model Directory `models/face_detection_yunet/LICENSE`)
- **Required Attribution:**
  ```text
  MIT License
  Copyright (c) 2020 Shiqi Yu

  Permission is hereby granted, free of charge, to any person obtaining a copy
  of this software and associated documentation files (the "Software"), to deal
  in the Software without restriction, including without limitation the rights
  to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
  copies of the Software, and to permit persons to whom the Software is
  furnished to do so, subject to the following conditions:

  The above copyright notice and this permission notice shall be included in all
  copies or substantial portions of the Software.
  ```
- **Notes:** OpenCV (`opencv-python-headless`) invokes YuNet on CPU. Weights remain outside the Git tree under the user's OS cache directory.

### Faster-Whisper & CTranslate2
- **Repository:** `https://github.com/SYSTRAN/faster-whisper`
- **Pinned Commit:** `619594221564e7928c830db85773aa407a047dcc` (`LICENSE`)
- **License & Upstream Copyright:**
  ```text
  MIT License

  Copyright (c) 2023 SYSTRAN

  Permission is hereby granted, free of charge, to any person obtaining a copy
  of this software and associated documentation files (the "Software"), to deal
  in the Software without restriction, including without limitation the rights
  to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
  copies of the Software, and to permit persons to whom the Software is
  furnished to do so, subject to the following conditions:

  The above copyright notice and this permission notice shall be included in all
  copies or substantial portions of the Software.

  THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
  IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
  FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
  AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
  LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
  OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
  SOFTWARE.
  ```
- **Notes:** Local speech-to-text inference runs cleanly on CPU `int8` by default (with automatic fallback if CUDA shared libraries are absent). Whisper model weights (`tiny`/`base`/`small`) are fetched on demand into HuggingFace/CTranslate2 local caches and carry upstream OpenAI Whisper MIT terms (`Copyright (c) 2022 OpenAI`).

---

## 2. Selectively Adapted Upstream MIT Components

All components listed below were inspected at their pinned upstream commits (`LICENSE` files verified MIT). Pursuant to the MIT License requirement that *"The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software"*, each upstream copyright notice is recorded alongside the governing MIT text below:

```text
MIT License — Applicable to All Listed Adapted Upstream Notices Below

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### A. Legacy Clipping Tool (`clip.py` — Local MVP Inspiration)
- **Original File & Symbols:** `clip.py` (`pick_moments`, `find_dynamic_boundaries`, `whisper_words`, `write_ass`, `caption_margin_for_video`)
- **Upstream Copyright & License:** `MIT License` — `Copyright (c) 2026 AnIntellectualBeing`
- **Modifications:** Adapted Devanagari transliteration tables and algorithmic ideas into structured Pydantic-validated modules inside `engine/python/src/osc_engine/{highlights.py,captions.py,captions_asr.py}` with FFmpeg single-pass scene detection, strict path/ASS escaping, safe fallback boundaries, and content-state review flags.

### B. `open-clip-editor` (`jaspher19/open-clip-editor`)
- **Repository:** `https://github.com/jaspher19/open-clip-editor`
- **Pinned Commit:** `f1fa94e35a54f29ba9de4bf8497767708d1fbd58` (`LICENSE` verified)
- **Upstream Copyright & License:** `MIT License` — `Copyright (c) 2026 Jaspher Tampos (Jaspher19) and contributors`
- **Adapted Patterns & Files:** Multi-frame Canny persistence edge scoring and stream-level caching pattern adapted into `engine/python/src/osc_engine/facecam_detector.py` (`compute_canny_edge_persistence`, `_band_edge_scores`, `_refine_seed_canny`) and `apps/api/src/modules/media-jobs/routes.ts` (`facecam:stream:<sourceId>`).

### C. `clipforge` (`druvemedia/clipforge`)
- **Repository:** `https://github.com/druvemedia/clipforge`
- **Pinned Commit:** `62bda5f8cdc2ad62cad35e6de5e4c420ab9eadec` (`LICENSE` verified)
- **Upstream Copyright & License:** `MIT License` — `Copyright (c) 2026 ClipForge Studio contributors`
- **Adapted Patterns & Files:** Bounded coordinate-descent webcam seed refinement (`_refine_seed_canny` in `facecam_detector.py`) and strictly opt-in experimental edge-clamped `delogo` erase filter evaluation (`_compute_delogo_rect` in `composer.py`, disabled by default).

### D. `StreamCut` (`xAmirHamza77/StreamCut`)
- **Repository:** `https://github.com/xAmirHamza77/StreamCut`
- **Pinned Commit:** `c6fede196a65c3776942961aea351f28e63eff66` (`LICENSE` verified)
- **Upstream Copyright & License:** `MIT License` — `Copyright (c) 2026 StreamCut contributors`
- **Adapted Patterns & Files:** Upscaled `2×2` corner tile second-pass detection for small faces (`_probe_corner_tiles_second_pass` in `facecam_detector.py`) and quarter-resolution downscale-blur-upscale backdrop optimization in `composer.py`.

### E. `clip-studio` (`gaur-adi/clip-studio`)
- **Repository:** `https://github.com/gaur-adi/clip-studio`
- **Pinned Commit:** `26806e709538385e92a419a581f3505ecca51147` (`LICENSE` verified)
- **Upstream Copyright & License:** `MIT License` — `Copyright (c) 2026 Aditya Gaur`
- **Adapted Patterns & Files:** Structured detection fallback codes (`fallbackReason`) and manual `sourceBox` override priority in `facecam_detector.py`, plus resolved layout plan metadata attached to `FilterGraphPlan.layout_plan` in `composer.py`.

### F. `autoclip` (`artbyjazi/autoclip`)
- **Repository:** `https://github.com/artbyjazi/autoclip`
- **Pinned Commit:** `5d0eac36fa615b79dd2104083bf273a96f8d68bb` (`LICENSE` verified)
- **Upstream Copyright & License:** `MIT License` — `Copyright (c) 2026 Jad Ghazi`
- **Adapted Patterns & Files:** Temporal IoU deduplication (`temporal_iou`), configurable highlight density controls (`low`/`normal`/`high`), and normalized per-signal contribution breakdowns in `engine/python/src/osc_engine/highlights.py`.

### G. `auto-captions` (`nikhil-reddy05/auto-captions`)
- **Repository:** `https://github.com/nikhil-reddy05/auto-captions`
- **Pinned Commit:** `42572bb8b66ae90f5e4612a82882030efdc034c7` (`LICENSE` verified)
- **Upstream Copyright & License:** `MIT License` — `Copyright (c) 2025 Nikhil Reddy`
- **Adapted Patterns & Files:** Data-driven caption preset separation and word-level timing grouping rules adapted into `CAPTION_PRESET_CATALOG`, `apply_caption_preset`, and `validate_ass_document` inside `engine/python/src/osc_engine/captions.py` and `captions_asr.py`.

---

## 3. System Prerequisites (User-Supplied, Not Bundled)

- **FFmpeg / FFprobe** (including `libass` / `ass` filter and optional hardware encoders such as NVIDIA NVENC): Users install their preferred build locally (e.g., LGPL or GPL desktop binary). Cliporyx invokes the installed `ffmpeg`/`ffprobe` executables via `shell=False` and does **not** redistribute FFmpeg binaries inside the repository.
- **System Fonts:** Captions use system-installed fonts (`Arial`, `Segoe UI`, `Segoe UI Black`, `Impact`, `Verdana`) with safe fallback to `Arial`; no font files are bundled or fetched at runtime.
- **Core Stack Libraries:** React, Vite, Fastify, Zod, Node.js built-in SQLite (`node:sqlite`), Lucide Icons, Pydantic v2, NumPy, Pillow, OpenCV (`opencv-python-headless`) — resolved cleanly from `package-lock.json` and `uv.lock`.
