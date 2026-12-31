# VetMind AI — Veteriner Teleradyoloji Platformu

Acıbadem Üniversitesi CSE 401/402 bitirme projesi · VRM Teknoloji iş birliğiyle.

**Multimodal / multi-model AI destekli veteriner teleradyoloji** prototipi. Platform radyoloğa yardımcı olur; otonom tanı koymaz.

| | |
|---|---|
| Backend sürüm | `0.3.0` |
| Frontend | React 19 · TypeScript · Vite 8 · Tailwind · React Router 7 |
| Backend | Python 3.11+ · FastAPI · Pydantic · pydicom |
| Kalıcılık | PostgreSQL (varsayılan, Alembic migration'ları) · SQLite (yerel geliştirme) · memory (testler) |
| Jobs | Thread worker (varsayılan) · opsiyonel RQ + Redis |
| Demo hazırlık | **GO** (sentetik veri) |
| Klinik üretim / gerçek AI | **NO-GO** |

> **Klinik sistem değildir.** Veteriner verisiyle eğitilmiş, klinik olarak doğrulanmış bir Vision AI / VLM yoktur; ücretli LLM varsayılan olarak kapalıdır. Varsayılan çıktılar `MOCK` / `SYNTHETIC` etiketlidir; uzman veteriner radyolog onayı zorunludur. Bu README hızlı başlangıç + ürün durumunun tek giriş noktasıdır; derinlik için [ARCHITECTURE.md](ARCHITECTURE.md) ve [docs/](docs/) belgelerine bakın.

---

## İçindekiler

1. [Proje özeti](#1-proje-özeti)
2. [Ne çalışıyor / ne yok](#2-ne-çalışıyor--ne-yok)
3. [Geliştirme fazları](#3-geliştirme-fazları)
4. [Hızlı başlangıç](#4-hızlı-başlangıç)
5. [Demo akışı](#5-demo-akışı)
6. [Sistem mimarisi](#6-sistem-mimarisi)
7. [Uçtan uca veri akışı](#7-uçtan-uca-veri-akışı)
8. [AI / Vision / LLM / RAG](#8-ai--vision--llm--rag)
9. [Rapor yaşam döngüsü](#9-rapor-yaşam-döngüsü)
10. [Auth, RBAC ve güvenlik](#10-auth-rbac-ve-güvenlik)
11. [Frontend](#11-frontend)
12. [API referansı](#12-api-referansı)
13. [Ortam değişkenleri](#13-ortam-değişkenleri)
14. [Opsiyonel altyapı](#14-opsiyonel-altyapı)
15. [Testler](#15-testler)
16. [Depo düzeni](#16-depo-düzeni)
17. [Swap-in noktaları](#17-swap-in-noktaları)
18. [Dokümantasyon indeksi](#18-dokümantasyon-indeksi)
19. [Uyarılar ve sonraki adımlar](#19-uyarılar-ve-sonraki-adımlar)

---

## 1. Proje özeti

VetMind AI, veteriner klinikleri ile uzman teleradyolog arasında köprü kurmayı hedefleyen bir **karar destek** prototipidir:

1. DICOM / doküman yükleme ve karantina  
2. Tür / modalite / bölge sınıflandırması + kullanıcı onayı  
3. Capability tabanlı model routing  
4. Vision adapter(lar) → yapılandırılmış bulgular  
5. Fusion / normalizasyon  
6. RAG destekli LLM taslak rapor  
7. Yapısal rapor doğrulama  
8. Uzman inceleme (approve / reject / revision) → immutable sürüm → print/PDF  

**Mimari desen:** Modular monolith. Tüm bağımlılıklar `backend/app/container.py` (`AppContainer`) içinde birleşir; HTTP katmanı ince router’lardır. Gerçek modeller adapter olarak eklenir; orchestrator yeniden yazılmaz.

---

## 2. Ne çalışıyor / ne yok

### Çalışan özellikler

| Alan | Durum |
|------|--------|
| **Frontend** | Landing, giriş/kayıt, şifremi unuttum / şifre sıfırlama, DICOM sürükle-bırak + tarayıcı viewer (W/L, dilim, zoom/pan, mesafe/açı/ROI, röntgende **VHS kalp ölçümü**), işleme ekranı, vaka listesi/detay, uzman inceleme, onaylı rapor (print → PDF), RAG bilgi tabanı, sistem durumu, rol gate |
| **Hasta kaydı ve önceki tetkikler (#108)** | Kliniğe ait hasta kaydı (mikroçip / klinik no opsiyonel), yeni vakada kayıtlı hasta seçimi ve DICOM `PatientID` / isim ile eşleşme önerisi, vaka sayfasında "Önceki tetkikler", yan yana karşılaştırma (senkron dilim/zoom/W-L, ölçüm farkı), raporda "önceki tetkike göre değişim" bölümü — bkz. [§8.7](#87-önceki-tetkiklerle-karşılaştırma) |
| **Sahip için sade dilde özet (#113)** | Onaylı rapordan hayvan sahibinin anlayacağı dilde özet: vaka sayfasında oluştur → düzenle → onayla → PDF. Mock modda tıbbi terim sözlüğüyle deterministik, gerçek modelde LLM. Doz / kesinlik / prognoz ifadeleri engellenir, isimler modele gitmez, "tanı değildir" notu her zaman eklenir; rapor revize olunca özet "güncel değil" olur |
| **Backend API** | Case / Job / Findings / Report / Review / DICOM / Documents / Auth / RAG / Health |
| **Quarantine** | Yerel disk `backend/data/quarantine/{ingest_id}/` + SHA256 + `manifest.json`; path sanitization |
| **DICOM** | Metadata parse (pydicom), Study→Series→Instance, sınıflandırma önerisi + onay; demo fixture: Brain MRI, Cervical MRI, Brain CT, Thorax XR |
| **Doküman** | PDF / JPG / PNG / text sniff → quarantine → metin çıkarma → multimodal VLM stub |
| **AI pipeline** | Router → mock Vision (MRI/CT/XR/VLM) → fusion → LLM (mock veya **gerçek model**: Ollama / OpenAI-uyumlu / Claude) + RAG → validator |
| **LLM katmanı** | Gerçek model bağlantısı, atıflı Türkçe rapor (`[F1]`/`[S1]`), iki adımlı üretim + onarım, yapılandırılmış ayırıcı tanılar, KVKK maskeleme, prompt-injection temizleme, atıf doğrulama + hakem (GREEN tarzı), uzman revizyonuyla yeniden yazma, uzman geri bildirim veri seti, değerlendirme aracı, Model Performansı sayfası — bkz. [§4.4](#44-gerçek-yapay-zekâ-modeliyle-çalıştırma-llm), [§8.3](#83-llm-katmanı) |
| **Async analyze** | Thread (varsayılan) veya RQ+Redis; job poll, timeout alanları, cooperative cancel |
| **Rapor yaşam döngüsü** | Append-only versiyonlama, onayda immutable snapshot, reject / revision-after-approve, `?version=N` |
| **RAG** | bge-m3 anlamsal embedding (varsayılan, Ollama; yoksa hash'e düşer) veya lexical; vektörler PostgreSQL'de (pgvector); kaynak kartları + bölge/tür filtresi; `rag_citations` UI; CT/MRI atlası ek kaynak olarak (içe aktarma betiği) — bkz. [§8.4](#84-rag) |
| **Auth** | Sunucu tarafı hesaplar (scrypt hash'li şifre), kayıt (veteriner, admin onayıyla), 15 dk JWT + dönen refresh token, çıkış, şifre değiştirme / sıfırlama, deneme sınırı (429), RBAC + klinik izolasyonu; auth varsayılan kapalı, protected deployment mode — bkz. [§10](#10-auth-rbac-ve-güvenlik) |
| **Kalıcılık** | Tek PostgreSQL veritabanı (#102): vakalar, kullanıcılar, bildirimler, mesajlar, token'lar, audit, geri bildirim, dersler; SQLite yalnızca yerel geliştirme, memory testler |
| **Gerçek görüntü modeli (röntgen)** | Göğüs/toraks röntgeni için hazır eğitilmiş DenseNet121 (TorchXRayVision, insan verisi) + MONAI ön işleme; 9 bulgu kodu — **demo amaçlı, veterinerde doğrulanmadı** — bkz. [§4.5](#45-gerçek-görüntü-modeliyle-çalıştırma-röntgen) |
| **Remote Vision** | `HttpRemoteVisionModel` + `scripts/mock_vision_server.py` iskeleti |
| **Provenance** | `source_kind` ∈ {mock, real, mixed}; UI’da DEMO/MOCK / REAL/MIXED banner’ları |
| **E2E** | Playwright tam klinik akış + negatif senaryolar; pytest Phase 6 journey suite |
| **Audit** | Append-only security audit (veritabanında `audit_events`; JSONL yedek mod). Admin → **Güvenlik / Audit** ekranı: filtre, şüpheli durumlar, CSV (#106) |

### Bilinçli olarak yok / ertelenmiş

| Yok | Açıklama |
|-----|----------|
| Eğitilmiş klinik Vision / VLM | Varsayılan: fixture mock; piksel analizi yok (`metadata_only`). `VETMIND_VLM_ENABLED` ile genel amaçlı bir VLM (ör. Gemini) görüntüleri yorumlayabilir ama veterinerde eğitilmiş/valide değildir. Röntgen için insan verisiyle eğitilmiş demo modeli takılabilir (§4.5); MR / BT için eğitilmiş model yok. Eğitim/değerlendirme altyapısı `ml/` ve `evaluation/` altında hazır, etiketli veteriner verisi bekleniyor |
| Ücretli / üretim LLM | Varsayılan `MockLLMProvider` |
| PACS'tan sorgulama / çekme (QIDO, WADO, C-FIND) | Yok. PACS veya cihaz çalışmayı DICOMweb STOW-RS ile kendisi gönderebilir: [docs/PACS_BAGLANTISI.md](docs/PACS_BAGLANTISI.md) |
| OCR | Doküman metin stub |
| Klinik onaylı bilgi bankası | Anlamsal arama (bge-m3 + pgvector) var; kaynaklar derlenmiş seed metinler, klinik onaylı değil |
| OAuth / SSO | Yok — e-posta + şifre ile sunucu hesapları (tarayıcıda hesap saklanmaz). Kayıtta e-posta doğrulaması var (#41) |
| Celery / K8s workers | Thread veya RQ |
| KMS / anahtar yönetim servisi | Karantina AES-256-GCM ile şifrelenebiliyor (#126) ve ClamAV taraması var; anahtar ortam değişkeninde, KMS entegrasyonu yok |
| Klinik validasyon | Validator `clinically_validated=True` engeller |
| Ödeme / faturalama | Gerçek tahsilat yok. Eski sahip portalının demo ödeme ve başvuru servisleri kaldırıldı (#87, #132); `demo_payments` tablosu eski veriler için duruyor — [arşiv belgesi](docs/arsiv/DEMO_PAYMENT_SUBMISSION_FLOW.md). Radyolog ödeme defteri (Admin) çalışıyor |

Frontend rol kapıları **yalnızca UX**’tir. Gerçek veya korumalı veri için backend auth zorunludur.

---

## 3. Geliştirme fazları

Bu raporlar tarihseldir (`docs/arsiv/`); güncel durum için kod ve bu README esastır.

| Faz | Belge | Konu | Sonuç |
|-----|-------|------|--------|
| 1–2 | [PHASE_1_1_AND_2.md](docs/arsiv/PHASE_1_1_AND_2.md) | DICOM ingest, quarantine, sınıflandırma, vaka yönetimi | Stabil |
| 3 | [PHASE_3_AI_READINESS.md](docs/arsiv/PHASE_3_AI_READINESS.md) | ImagingModelInput, execution policy, job cancel/timeout, LLM DTO | Adapter sözleşmeleri hazır; mock default |
| 4 | [PHASE_4_REPORT_LIFECYCLE.md](docs/arsiv/PHASE_4_REPORT_LIFECYCLE.md) | Rapor versiyonlama, uzman inceleme sertleştirme, print-to-PDF | Immutable onaylı sürümler |
| 5 | [PHASE_5_SECURITY_PERFORMANCE.md](docs/arsiv/PHASE_5_SECURITY_PERFORMANCE.md) | Auth/tenant, quarantine integrity, audit, retention hooks, concurrency | Protected mode kapıları |
| 6 | [PHASE_6_END_TO_END_READINESS.md](docs/arsiv/PHASE_6_END_TO_END_READINESS.md) | Sentetik E2E + release readiness | Demo **GO** · klinik **NO-GO** |
| 6.1 | [PHASE_6_1_FULL_WORKFLOW_E2E.md](docs/arsiv/PHASE_6_1_FULL_WORKFLOW_E2E.md) | Browser tam klinik workflow | Playwright yeşil |

---

## 4. Hızlı başlangıç

### 4.0 Docker ile tek komut (önerilen deneme yolu)

**Gereksinim:** Docker Desktop (veya Docker Engine + Compose v2). Node/Python kurmak gerekmez.

```bash
docker compose up --build
```

- Arayüz: **http://localhost:8080** · demo giriş `vet@demo.local` / `demo1234` (diğer hesaplar §5)
- İki servis: `backend` (FastAPI, Python 3.12) ve `web` (nginx: derlenmiş arayüz + `/api` → backend proxy)
- Üç servis: `db` (PostgreSQL 16 + pgvector: bütün kayıtlar ve RAG vektörleri), `backend`, `web`. İsteğe bağlı ChromaDB yalnızca `--profile chroma` ile açılır. SQLite dosyası oluşmaz; DICOM dosyaları `vetmind_data` volume'unda kalır. `docker compose down` veriyi korur, `docker compose down -v` hepsini siler
- Ayarlar: compose dosyasının yanına `.env` koyup `VETMIND_*` değişkenlerini yazın (bkz. `backend/.env.example`). Port: `VETMIND_WEB_PORT` (varsayılan 8080)
- Bilgi bankası araması varsayılan olarak **bge-m3** (anlamsal) kullanır: bilgisayarda Ollama çalışıyor ve `ollama pull bge-m3` yapılmışsa backend ona `host.docker.internal` üzerinden bağlanır. Ollama yoksa sistem hata vermeden kelime benzerliğiyle (hash) açılır; Admin → **Sistem Durumu** hangisinin çalıştığını ve uyarıyı gösterir
- Varsayılanlar demo modudur: auth kapalı, mock LLM. Gerçek LLM için `VETMIND_LLM_PROVIDER` ve ilgili ayarlar (§4.4) `.env`'e eklenir. Ollama bilgisayarda çalışıyorsa `VETMIND_LLM_ENDPOINT=http://host.docker.internal:11434/v1`. Görüntü okuma (VLM) için ayrıca `VETMIND_VLM_ENABLED=1`, `VETMIND_VLM_MODEL_ID=<görüntü modeli>` ve `VETMIND_PIXEL_ANALYSIS_OPT_IN=1`; görüntüler `VETMIND_LLM_ENDPOINT`'e gider, gerçek vakada yerel/okul sunucusu kullanın. `docker-compose.yml` bu ayarları backend'e geçirir; değiştirince `docker compose up -d backend`
- **Yerel model doğrulaması:** localhost adresi modelin yerel olduğunu göstermez; Ollama'nın bulut modelleri (`ad:cloud`) da aynı porttan çalışır ve veriyi dışarı gönderir. Bu yüzden her istekten önce sunucuya sorulur: model Ollama'da kurulu ve uzak (remote) değilse, ağırlık özeti varsa gönderilir. Görüntü için Ollama'nın bulut özelliklerinin kapalı olması da şarttır (`OLLAMA_NO_CLOUD=1` ile başlatın; Ollama `/api/status` ile bunu doğrular). Doğrulanamayan her durumda (sunucu kapalı, eski Ollama, model kurulu değil, bulut modeli, başka bir sunucu) hiçbir veri gönderilmez. Yerel ağdaki bir sunucu (okul GPU'su, Docker servis adı) yalnızca `VETMIND_TRUSTED_MODEL_ORIGINS=http://10.0.0.5:11434` ile güvenilir sayılır. `VETMIND_LOCAL_MODELS_ONLY=1` dış servisleri (Gemini, OpenAI) tamamen kapatır; `VETMIND_OLLAMA_REQUIRE_NO_CLOUD=all` bulut kapalı şartını metin modellerine de uygular (`app/security/model_endpoint.py`).
- **Model kimliği:** VLM sonucunun sürümü cevap veren modelin adını, ağırlık özetini, prompt sürümünü ve sağlayıcıyı içerir (`qwen3-vl:4b-instruct@1a2b3c4d5e6f|vlm-v5-…|ollama`). Yedek model devreye girerse sürüm `mixed:` ile başlar; performans ekranında modeller birbirine karışmaz.
- **Birden fazla görüntü modeli (VLM):** `VETMIND_VLM_MODELS` bir JSON listesidir; her eleman kendi kimliği, sağlayıcısı, adresi, süresi ve yedekleriyle ayrı bir model olur. Vakaya uyan her model sırayla, birbirinden bağımsız çalışır; her biri kendi gizlilik kontrolünden geçer ve sonucu ayrı saklanır (uzman ekranındaki **Modeller** sekmesi; türü ve yeri uyuşan bulgular farklı yazılsa da yan yana gelir: `app/llm/finding_match.py`). Biri başarısız olursa diğerleri korunur. Liste yoksa eski tek model ayarları (`VETMIND_VLM_MODEL_ID` …) aynen çalışır; ikisi de `VETMIND_VLM_ENABLED=1` ister. Hatalı bir liste uygulamayı açtırmaz. API anahtarı listeye yazılmaz; `api_key_env` ile anahtarın durduğu ortam değişkeninin adı verilir (`app/models/vlm_registry.py`):

  ```bash
  VETMIND_VLM_ENABLED=1
  VETMIND_VLM_MODELS='[{"id":"vlm-qwen3-vl-4b","provider":"ollama","model":"qwen3-vl:4b-instruct"},
                       {"id":"vlm-medgemma-1-5","provider":"ollama","model":"medgemma1.5:4b","timeout_s":300}]'
  ```
- Gizlilik kapısı: VLM uç noktası bu makinenin / dağıtımın dışındaysa (ör. Gemini), görüntüde yazı olabilecek kareler gönderilmez: `BurnedInAnnotation=YES`, ikincil çekim (Secondary Capture) ve kenarlarında yazıya benzeyen alan olan kareler. Tutulan kare sayısı analiz uyarılarında yazar; hiçbiri gönderilemezse analiz nedeniyle durur. Yerel uç noktalar (localhost, Docker servis adı, özel ağ IP'si) etkilenmez. Kontrol bir eleme, OCR değildir: anatomi üstüne yazılmış küçük/soluk yazıyı kaçırabilir (`app/imaging/burned_in_text.py`).
- Eski SQLite verisi varsa: `docker compose exec backend python scripts/migrate_sqlite_to_postgres.py --data-dir <eski data klasörü>` (bkz. §6 Kalıcılık)
- Opsiyonel Redis (RQ işleri): `backend/docker-compose.yml`

Geliştirme yaparken (hot reload) aşağıdaki yerel kurulum kullanılır.

**Gereksinimler:** Node.js 18+ · Python 3.11+

### 4.1 Backend

```bash
cd backend
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
uvicorn app.main:app --reload --port 8000
```

**Windows (PowerShell):** Python 3.12 önerilir (3.13+ sürümlerinde bazı paketlerin hazır sürümü olmayabilir).

```powershell
cd backend
py -3.12 -m venv .venv
.\.venv\Scripts\Activate.ps1      # "running scripts is disabled" hatası: Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
pip install -r requirements-dev.txt
uvicorn app.main:app --reload --port 8000
```

**Anlamsal arama (önerilen, ~1.2 GB):** [Ollama](https://ollama.com) kurup bir kez `ollama pull bge-m3` çalıştırın. Backend açılışta bge-m3'e bağlanır; Ollama kapalıysa veya model yoksa uyarı verip hash embedding ile devam eder (`VETMIND_RAG_EMBEDDING=hash` ile kapatılır).

Kurulumdan sonra backend her işletim sisteminde repo kökünden `npm run backend:dev` ile de başlatılabilir
(`scripts/backend.mjs`, `.venv`'deki Python'u bulur). Kod değiştiği halde backend eski gibi davranıyorsa
otomatik yeniden yükleme takılmış olabilir: `Ctrl+C` ile durdurup yeniden başlatın.

### 4.2 Frontend (ayrı terminal, repo kökü)

```bash
npm install
npm run dev
```

| Servis | URL |
|--------|-----|
| UI | http://localhost:5173 |
| OpenAPI | http://127.0.0.1:8000/docs |
| Health | http://127.0.0.1:8000/api/v1/health |

Vite `/api` → `http://127.0.0.1:8000` (`vite.config.ts`).  
Kalıcılık varsayılanı PostgreSQL'dir (#102). Yerelde en kolay yol repo kökünden yalnızca veritabanını açmak:

```bash
docker compose up -d db        # localhost:5432, kullanıcı/şifre vetmind/vetmind
npm run backend:dev            # şema ilk açılışta migration'larla kurulur
```

Docker yoksa `VETMIND_STORAGE=sqlite` ile aynı tablolar tek dosyada (`backend/data/vetmind.sqlite3`) tutulur.

### 4.3 npm script’leri

| Script | Ne yapar |
|--------|----------|
| `npm run dev` | Vite UI (`--open`) |
| `npm run build` | `tsc` + üretim build |
| `npm run check:bundle` | `build` sonrası ilk yükleme JS bütçesi (gzip ≤ 160 KB, grafik parçası ilk açılışta yüklenemez); kalan yeri bayt olarak yazar. CI her PR'da çalıştırır |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Vitest |
| `npm run verify` | Değişikliğin gerektirdiği kontroller (`-- --quick`: birkaç saniyelik kısa hali) |
| `npm run -s where -- <terim>` | Uç, ayar, sayfa, ekran metni, fonksiyon veya belge bölümünün dosya ve satırı; dosya yolu verilirse o dosyanın içindekiler listesi |
| `npm run -s parallel` | Aynı anda çalışılan kopyalar (worktree), ortak değişen dosyalar ve birleştirme çakışmaları |
| `npm run backend:dev` | uvicorn (`.venv`), sahte (mock) LLM |
| `npm run backend:dev:ai` | uvicorn + **gerçek model**: Ollama `qwen2.5:7b`, prompt v5, hakem açık (§4.4) |
| `npm run backend:dev:vision` | `backend:dev:ai` + **gerçek röntgen modeli** (§4.5) |
| `npm run backend:test` | pytest |
| `npm run e2e` | Playwright (sistem Chrome; browser indirmez; Windows'ta da çalışır) |
| `npm run e2e:ui` | Playwright UI mode |
| `npm run build:share` | Paylaşım build (`dist-share`) |

`VITE_ENABLE_DEMO_FIXTURES=1` ile başlatılan arayüz örnek DICOM setlerini ve "örnekle doldur" düğmelerini gösterir (yalnızca yerel deneme ve testler).

### 4.4 Gerçek yapay zekâ modeliyle çalıştırma (LLM)

Varsayılan kurulum raporları **şablon (mock)** ile yazar. Gerçek bir dil modeliyle rapor yazdırmak için
bilgisayarda ücretsiz çalışan **Ollama** kullanılır; internet ya da API anahtarı gerekmez, hasta verisi
bilgisayardan çıkmaz.

**Gereksinimler:** §4'tekilere ek olarak [Ollama](https://ollama.com) · en az **16 GB RAM** önerilir
(8 GB'ta çalışır ama yavaştır) · ~5 GB boş disk.

**İlk kurulum (bir kez):**

```bash
# 1) Modeli indir (~4,7 GB)
ollama pull qwen2.5:7b

# 2) Backend bağımlılıkları (henüz kurulmadıysa)
cd backend && python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt && cd ..

# 3) Frontend bağımlılıkları
npm install
```

**Her çalıştırmada — iki terminal:**

| Terminal | Komut | Ne yapar |
|----------|-------|----------|
| 1 | `npm run backend:dev:ai` | API (8000) — gerçek modelle. **Kapatmayın.** |
| 2 | `npm run dev` | Arayüz (5173) — tarayıcı otomatik açılır |

**Bağlam penceresi (#129):** Ollama varsayılan olarak 4096 token tutar ve daha uzun bir prompt'un başını **hata vermeden** atar; uzun öyküde rapor talimatları kaybolabilir. Ollama'yı daha geniş pencereyle başlatın ve backend'e aynı sayıyı söyleyin:

```bash
OLLAMA_CONTEXT_LENGTH=16384 ollama serve          # Windows: setx OLLAMA_CONTEXT_LENGTH 16384, Ollama'yı yeniden başlatın
export VETMIND_LLM_CONTEXT_TOKENS=16384           # sığmayan / kesilen prompt'ta backend loguna uyarı düşer
```

**Yerel model doğrulaması (Aralık 2026).** Backend her istekten önce Ollama'ya modelin gerçekten bu
bilgisayarda çalıştığını sorar; doğrulayamazsa hiçbir vaka verisi göndermez ve nedenini Türkçe yazar.
Ekip için pratikte:

- **Modeli önceden indirin** (`ollama pull qwen2.5:7b`, `ollama pull bge-m3`). İndirilmemiş bir model
  adı Ollama'da buluta gidebileceği için reddedilir.
- **Bulut modelleri** (`ad:cloud`, `…-cloud`) ve onların başka adla kopyaları hiçbir zaman kullanılmaz.
- **Görüntü okuma (VLM) için** Ollama bulut özellikleri kapalı başlatılmalı; Ollama ≥ 0.12 bunu `/api/status`
  ile bildirir:

  ```bash
  OLLAMA_NO_CLOUD=1 OLLAMA_CONTEXT_LENGTH=16384 ollama serve
  # macOS uygulaması: launchctl setenv OLLAMA_NO_CLOUD 1, ardından Ollama'yı yeniden başlatın
  # ya da ~/.ollama/server.json → {"disable_ollama_cloud": true}
  ```

  Metin modelleri (rapor, sohbet, RAG) için bu şart varsayılan olarak aranmaz; model düzeyinde doğrulama
  yeterlidir (`VETMIND_OLLAMA_REQUIRE_NO_CLOUD=all` ile metne de uygulanır).
- **Başka bir bilgisayardaki** model sunucusu (okul GPU sunucusu, Docker Compose servis adı, `192.168…`)
  artık kendiliğinden güvenilir sayılmaz: adresini `VETMIND_TRUSTED_MODEL_ORIGINS` ile verin.
  Bilgisayarınızdaki Ollama (`localhost`, `127.0.0.1`, Docker'dan `host.docker.internal`) ek ayar istemez.
- Hata mesajı "Gizlilik: …" ile başlar ve hangi şartın sağlanmadığını söyler (ör. "OLLAMA_NO_CLOUD=1 ile
  yeniden başlatın", "Model bu Ollama sunucusunda kurulu değil").

Uygulamayı **http://localhost:5173** adresinden kullanın. `http://127.0.0.1:8000` bir web sayfası değildir;
tarayıcıda açınca `404 Not Found` görmeniz normaldir.

**Windows:** `npm run backend:dev:ai` Windows'ta da çalışır. Ayarları değiştirmek isterseniz (ör. hakemi
açmak) PowerShell'de elle:

```powershell
cd backend
$env:VETMIND_LLM_PROVIDER="ollama"; $env:VETMIND_LLM_MODEL_ID="qwen2.5:7b"; $env:VETMIND_LLM_TIMEOUT_S="180"; $env:VETMIND_LLM_VERIFY="true"
.venv\Scripts\uvicorn app.main:app --reload --port 8000
```

**Ne kadar sürer:** Bir rapor dizüstü bilgisayarda **~1 dakika** (taslak → gerekirse onarım → ayırıcı tanılar
→ hakem denetimi). İşleme ekranının beklemesi normaldir; arayüz 5 dakikaya kadar bekler.

**Sorun giderme:**

| Belirti | Neden / çözüm |
|---------|---------------|
| `Error: connect ECONNREFUSED 127.0.0.1:8000` | Arayüz, API'den önce açıldı ya da API kapalı. Önce Terminal 1'i başlatın. |
| Tarayıcıda `127.0.0.1:8000` → `404 Not Found` | Normal; arayüz 5173'te. |
| Analiz "LLM hatası" ile başarısız | Model indirilmemiş (`ollama list` ile bakın) ya da Ollama kapalı. Sahte rapora düşülmez; bilinçli. |
| "timed out" | Eski bir sürüm (15 sn bekliyordu). `git pull` yapın; şimdi 5 dk bekler. |
| Onayla / Reddet düğmeleri görünmüyor (beyaz) | Uzun süredir açık eski `npm run dev`; `Ctrl+C` ile kapatıp yeniden başlatın. |
| Çok yavaş | RAM yetersiz ya da başka model de yüklü. `ollama ps` ile bakın; hakemi kapatmak için `VETMIND_LLM_VERIFY=false`, otomatik düzeltmeyi kapatmak için `VETMIND_LLM_AUTO_REVISE=false`. |

Modelsiz çalışmak (arkadaşınızda Ollama yoksa) için eskisi gibi `npm run backend:dev`.

#### DICOM sınıflandırıcıda yapay zekâ (isteğe bağlı)

Yüklenen çalışmanın bölgesini ve hayvan türünü önce **kurallar** (Türkçe + İngilizce anahtar kelimeler)
belirler. `VETMIND_CLASSIFIER_LLM=1` ile dil modeli yalnızca boşlukları doldurur: kuralların hiç bölge izi
bulamadığı açıklamalar (ör. "HIPOFIZ MR") ve ırk adından tür ("Golden Retriever" → köpek). Kuralların
bulduğu bölgeyi değiştirmez; farklı düşünürse vaka "çelişkili" işaretlenir. Modalite her zaman DICOM
etiketinden gelir. Modele hasta adı, kimlik ve tarih gönderilmez. Model kapalıysa kurallarla devam edilir.

Rapor modeliyle aynı model (`qwen2.5:7b`) kullanılır; ek indirme gerekmez. Daha küçük `qwen2.5:3b`
denendi ama sözlük dışı terimlerde (hipofiz, serebellum, trakea…) hiç bölge bulamadı, bu yüzden önerilmez
(gerekirse `VETMIND_CLASSIFIER_LLM_MODEL_ID` ile ayrı model seçilebilir).

macOS / Linux — `backend:dev:ai` ortamına ek olarak:

```bash
cd backend && VETMIND_LLM_PROVIDER=ollama VETMIND_LLM_MODEL_ID=qwen2.5:7b VETMIND_CLASSIFIER_LLM=1 \
  .venv/bin/uvicorn app.main:app --reload --port 8000
```

Windows (PowerShell):

```powershell
cd backend
$env:VETMIND_LLM_PROVIDER="ollama"; $env:VETMIND_LLM_MODEL_ID="qwen2.5:7b"; $env:VETMIND_CLASSIFIER_LLM="1"
.venv\Scripts\uvicorn app.main:app --reload --port 8000
```

**Ölçüm** (24 Türkçe/zor sentetik vaka, `eval/classification_eval_set_tr.json`; ekip tarafından yazıldı,
klinik validasyon değildir):

| | Bölge | Tür | Süre / vaka |
|---|---|---|---|
| Kurallar + Türkçe sözlük | %87,5 | %66,7 | ~0 |
| + `qwen2.5:3b` | %87,5 | %100 | ~2,8 sn |
| + `qwen2.5:7b` | **%95,8** | **%100** | ~3,2 sn |

Sözlük öncesi kurallar ilk 19 vakada bölgede yalnızca %36,8 doğruydu; Türkçe anahtar kelimeler bunun
çoğunu kapattı. Modelin katkısı sözlük dışı terimlerde (bölge) ve ırk adlarında (tür). Modelin kuralların
bulduğu bölgeyi değiştirmesine izin verilen ara denemede bölge doğruluğu düştü (`kafa` → boyun
karışıklığı), bu yüzden model yalnızca boşluk doldurur. Kendi ölçümünüz için:

```bash
cd backend && VETMIND_LLM_PROVIDER=ollama .venv/bin/python scripts/classification_eval.py \
  --set eval/classification_eval_set_tr.json --models qwen2.5:7b,qwen2.5:3b
```

Windows'ta ilk istek ekran kartı hazırlanırken 15–70 sn sürebilir; zaman aşımı olursa sınıflandırma o
yükleme için kurallarla devam eder (`VETMIND_CLASSIFIER_LLM_TIMEOUT_S` ile süre artırılabilir).

### 4.5 Gerçek görüntü modeliyle çalıştırma (röntgen)

Varsayılan kurulumda görüntü analizi **sahte (mock)** çalışır. Göğüs/toraks röntgenini gerçek bir yapay
zekâ modeliyle analiz ettirmek için aşağıdakileri **bir kez** yapın. Yapmazsanız uygulama eskisi gibi mock
ile çalışmaya devam eder; hiçbir şey bozulmaz.

> ⚠️ Bu model **insan** göğüs röntgenleriyle eğitildi (TorchXRayVision, DenseNet121). Köpek/kedi
> görüntülerinde ne kadar doğru olduğu **bilinmiyor**. Sistem bunu her raporda uyarı olarak yazar ve
> modeli `clinically_validated=false` olarak işaretler. Demo ve başlangıç noktasıdır, teşhis aracı değildir.

**Gereksinimler:** §4.4'tekiler (Ollama + `qwen2.5:7b`) · ~2 GB ek disk (PyTorch + MONAI).

**İlk kurulum (bir kez, repo kökünden):**

```bash
# 1) Görüntü kütüphanelerini kur (PyTorch, MONAI, TorchXRayVision — ~1–2 GB, birkaç dakika)
cd backend && .venv/bin/pip install -r requirements-vision.txt

# 2) Model dosyasını oluştur (~30 MB indirir; artifacts/vet-xr-thorax-v1/model.pt yazar)
.venv/bin/python scripts/export_xray_model.py
cd ..
```

Model dosyası **Git'e girmez** (`artifacts/` yok sayılır); her bilgisayarda 2. adımla oluşturulur.

**Her çalıştırmada — iki terminal:**

| Terminal | Komut | Ne yapar |
|----------|-------|----------|
| 1 | `npm run backend:dev:vision` | API (8000) — gerçek LLM **ve** gerçek röntgen modeli. **Kapatmayın.** |
| 2 | `npm run dev` | Arayüz (5173) |

**Nasıl denenir:** Veteriner olarak Yeni Vaka → tetkik yükleme adımından bir **göğüs röntgeni** (DX/CR, bölge THORAX)
yükleyin, tür seçin, onay kutularını işaretleyip analizi başlatın. Röntgen analizi 1–2 saniye sürer; ardından
rapor qwen ile yazılır (birkaç dakika). Bulgular "gerçek model" (`source_kind=real`) olarak görünür.

**Model hangi bulguları verir:** kalp büyümesi (`CARDIOMEGALY_SUSPECTED`), plevral sıvı
(`PLEURAL_EFFUSION_SUSPECTED`), akciğer opasitesi (`PULMONARY_OPACITY`), pnömotoraks, konsolidasyon,
ödem, nodül, toraks kitlesi, kırık. Eşik 0,5; altında kalan bulgu rapora girmez (bu "normal" anlamına gelmez).

**Sınırlar:** Sadece **röntgen + toraks** gerçek modele gider. MR ve BT yüklemeleri hâlâ mock ile çalışır
(bu modaliteler için eğitilmiş model takılmadı). Model kutu çizmez, sadece bulgu sınıflandırır.

**İsteğe bağlı — dosya sabitleme:** `export_xray_model.py` çıktısında bir `sha256:` değeri yazar.
`VETMIND_LOCAL_TORCH_WEIGHTS_SHA256=<değer>` verirseniz, dosya değişirse sistem modeli yüklemeyi reddeder.

**Windows:** `npm run backend:dev:vision` Windows'ta da çalışır. PowerShell'de elle başlatmak için:

```powershell
cd backend
$env:VETMIND_LLM_PROVIDER="ollama"; $env:VETMIND_LLM_MODEL_ID="qwen2.5:7b"; $env:VETMIND_LLM_TIMEOUT_S="600"; $env:VETMIND_LLM_VERIFY="false"
$env:VETMIND_PIXEL_ANALYSIS_OPT_IN="true"; $env:VETMIND_LOCAL_TORCH_MODEL_ID="vet-xr-thorax-v1"
$env:VETMIND_LOCAL_TORCH_ENTRYPOINT="app.models.entrypoints.xray_monai:build_entrypoint"
$env:VETMIND_LOCAL_TORCH_WEIGHTS_PATH="../artifacts/vet-xr-thorax-v1/model.pt"
$env:VETMIND_LOCAL_TORCH_MODALITIES="XR"; $env:VETMIND_LOCAL_TORCH_REGIONS="THORAX"; $env:VETMIND_LOCAL_TORCH_MODEL_VERSION="0.1.0-txrv-human"
.venv\Scripts\uvicorn app.main:app --reload --reload-dir app --port 8000
```

**Sorun giderme:**

| Belirti | Neden / çözüm |
|---------|---------------|
| Röntgen bulguları hâlâ "mock / demo" | (a) Backend `backend:dev:vision` ile değil, `backend:dev` / `backend:dev:ai` ile açık — kapatıp doğru komutla başlatın. (b) Model dosyası yok (2. adım yapılmamış) — sistem bu durumda hata vermez, mock'a geçer; `ls artifacts/vet-xr-thorax-v1/model.pt` ile bakın. |
| Analiz "PyTorch unavailable" / "MONAI unavailable" ile başarısız | 1. adım yapılmamış: `requirements-vision.txt` kurun. |
| "does not match the pinned SHA-256" | Model dosyası yeniden oluşturulmuş; yeni `sha256:` değerini verin ya da sabitlemeyi kaldırın. |
| Rapor yazılırken tarayıcı takılıyor | qwen ekran kartını %100 kullanıyor. Birkaç dakika bekleyin; sayfayı kapatsanız da analiz arkada sürer. |
| İki backend aynı anda (ör. 8000 mock, 8001 vision) | Arayüzü `VETMIND_API_PROXY=http://127.0.0.1:8001 npx vite --port 5175` ile ikinci backend'e bağlayın. |

---

## 5. Demo akışı

### Hesaplar

Şifre hepsi: `demo1234`

| E-posta | Rol | Tipik kullanım |
|---------|-----|----------------|
| `vet@demo.local` | Veteriner hekim | DICOM yükle, vaka oluştur, analiz başlat |
| `tasarim@demo.local` | Dr. Tasarım (yeni tasarım denemesi) | Aynı ekranlar, denenen yeni görünümle. Sunucuda ayrı hesap değildir: `vet@demo.local` olarak giriş yapar, aynı örnek vakaları görür; ayarları da ortaktır (ad hariç). Yalnızca demo modda |
| `expert@demo.local` | Uzman Veteriner Radyolog (VRM) | İnceleme / onay / red / revizyon |
| `clinic-owner@demo.local` | Klinik sahibi | Klinik vakaları ve raporlar |
| `admin@demo.local` | Admin | Kullanıcılar, bilgi tabanı, sistem durumu |

Admin → **Kullanıcılar** sayfasında oluşturulan hesaplar da giriş ekranından giriş yapabilir.

VetMind AI B2B bir platformdur: hayvan sahipleri sistem kullanıcısı değildir, hesap açamaz ve
e-posta almaz. Vakayı veteriner doğrudan açar; sahip adı isteğe bağlıdır. Rapor onaylanınca
vakayı gönderen veterinere bilgilendirme e-postası gider (`VETMIND_SMTP_HOST` ayarlıysa).

### Örnek vakalar

Demo için yedi hazır vaka backend'e **gerçek vaka olarak** yüklenebilir (sentetik DICOM; görüntüleyici,
atama, onay ve rapor uçtan uca çalışır):

| Hasta | Görüntü | Durum |
|-------|---------|-------|
| Duman (kedi), 4 ay önce | Beyin MR | Onaylandı (önceki tetkik, #108) |
| Duman (kedi) | Beyin MR | Onaylandı |
| Zeytin (köpek) | Toraks röntgeni | Onaylandı |
| Tarçın (köpek) | Servikal MR | Revizyon istendi |
| Paşa (köpek) | Servikal MR | Uzmana atandı, acil |
| Karamel (köpek) | Beyin BT | Manuel inceleme bekliyor (AI taslağı yok) |
| Pamuk (kedi) | Beyin MR | Taslak |

```bash
cd backend
python scripts/seed_demo.py           # örnekleri yükle
python scripts/seed_demo.py --reset   # sil ve yeniden yükle (demo öncesi temiz başlangıç)
python scripts/seed_demo.py --remove  # yalnızca örnekleri sil
```

Klinik izolasyonu testleri ve vaka deposu benchmark'ı aynı çok klinikli örnek veriyi kullanır:
üç klinik (A, B ve C), her klinikte iki hasta, her hastada 180 gün önce onaylanmış bir çalışma
ve 2 gün önceki, incelemede bir çalışma. Elle yüklemek için (demo hesapları açık olmalı):
`python scripts/seed_demo.py --world --staff-password '<güçlü şifre>'`. C kliniğinin
veteriner ve radyoloğu bu şifreyle oluşturulur. Bu vakalar da demo vakası sayılır:
`--reset` ve `--remove` onları da siler.

Windows'ta `python` yerine `.\.venv\Scripts\python.exe`. Otomatik yükleme için backend'i
`VETMIND_DEMO_SEED=1` ile başlatın; yalnızca **hiç vaka yokken** çalışır.

Örnek vakalar `demo_seed` ile işaretlidir: `--remove` gerçek vakalara dokunmaz; vakayla birlikte analiz
işlerini, DICOM kayıtlarını, karantina dosyalarını, bildirimleri ve vakaya bağlı mesajları siler. Örneklerin
onayları uzman geri bildirim veri setine ve Model Performansı sayfasına **girmez**. Gerçek veriye geçerken
yeni ve boş bir veritabanıyla başlamak en temizidir.

### Demo öncesi notlar

- **Ayrı bir demo kurulumu kullanın.** Geliştirme verisinden ayrı, yalnızca örnek vakaların olduğu ikinci bir
  Docker kurulumu açılır (kendi veritabanı ve dosya alanı vardır): `VETMIND_WEB_PORT=8081 VETMIND_DB_PORT=5433
  VETMIND_DEMO_SEED=1 VETMIND_PUBLIC_BASE_URL=http://localhost:8081 docker compose -p vetmind-demo up -d --build`.
- **Gerçek modelle analiz dakikalar sürer** (8 GB ekran kartı, `qwen3.5:9b`, 12 görüntü: yaklaşık 4–5 dakika). Akışı
  hazır örnek vakalar üzerinden gösterin ya da analizi önceden başlatın.
- **Modeli önceden ısıtın.** İlk istek modeli belleğe yükler ve yavaştır; demodan önce bir analiz çalıştırın.
- **Köpek, omurga, BT ve röntgen örneklerinde AI taslağı yoktur** (§8.1, `VETMIND_AI_MODULES`); onaylı olanların raporu örnek uzman metnidir. AI akışını Duman veya Pamuk ile gösterin.
- **Doğruluk iddiasında bulunmayın.** Yapay zekâ çıktısı taslaktır, raporu uzman onaylar. Model, içinde anatomi
  olmayan yapay bir görüntüyü de beyin gibi yorumlayabilir.
- **Sistem Durumu ekranını göstermeyin.** Oradaki servis, GPU ve dağıtım kartları temsilîdir.
- Demoda kullanılacak sürümü önceden bir kez baştan sona deneyin; sonra kurulumu yenilemeyin.

### Önerilen senaryo (5–10 dk)

1. `vet@demo.local` ile giriş → **Yeni Vaka** (`/vakalar/yeni`).  
2. Tetkik yükleme adımında `.dcm` dosyalarını sürükle (demo build'inde hazır Brain MRI / CT / Thorax XR örnekleri de var).  
3. Viewer’da dilim gez (`Im: n/m`); W/L / zoom / pan isteğe bağlı.  
4. Metadata sınıflandırma önizlemesini onayla → **Demo analize devam et**.  
5. İşleme ekranında `DEMO / MOCK ANALYSIS` ve job alanlarını gör.  
6. **Vakalar → Backend’den yenile** (PostgreSQL kalıcılık; restart sonrası da kalır).  
7. Vaka detay → **Bulgular** → mock / SYNTHETIC provenance.  
8. Üst barda rolü **Uzman Veteriner Radyolog** yap → **Çalışma alanı** (`/calisma`) → **Onayla**.  
9. Vaka geçmişinde sürüm / immutable; **Raporlar** → onaylı rapor; **PDF olarak indir**.  
10. İsteğe bağlı: Admin → **Bilgi Tabanı** (RAG search).

### Gerçek LLM ile önerilen senaryo (§4.4 kurulumundan sonra)

1. `vet@demo.local` → yeni vaka / DICOM demo → analizi başlat (~1 dk).
2. Vaka detay → **AI Ön Değerlendirme**: Türkçe rapor, `F1` / `S2` atıf rozetleri (tıklayınca kaynak pasajı vurgulanır),
   **Olası Ayırıcı Tanılar** (Yüksek / Orta / Düşük olasılık + atıflar), **Doğrulama katmanı** kartı.
3. Rol **Uzman** → **Çalışma alanı** → **Revizyon** → gerekçe kodu + gerekçe yaz
   (ör. "Ayırıcı tanıya histiyositik sarkomu ekle") → **Yapay zekâ ile yeniden yaz** → ~1 dk sonra yeni sürüm (v2);
   eski sürüm **Rapor geçmişi**'nde.
4. **Onayla** → onaylı rapor / PDF.
5. Rol **Admin** → **Model Performansı**: onay oranı, düzeltmesiz onay, en çok düzeltilen bölüm, son değerlendirme tablosu.

Alternatif: **Yeni Vaka** ile sentetik senaryolar (`ct_brain_suspected`, `xr_thorax_suspected`, `document_context`, …) veya eski yerel prototip pipeline.

---

## 6. Sistem mimarisi

```text
┌──────────────────────────────┐
│  React UI (Vite :5173)       │  Landing, Login, DICOM, Processing,
│  AppContext + backend.ts     │  CaseDetail, ExpertReview, RAG KB
└──────────────┬───────────────┘
               │  /api → proxy
               ▼
┌──────────────────────────────┐
│  FastAPI (:8000) /api/v1/*   │  İnce HTTP router’lar
│  Auth (opsiyonel JWT+API key)│
└──────────────┬───────────────┘
               │
               ▼
┌──────────────────────────────┐
│  AppContainer (DI root)      │  settings → repo, quarantine,
│  backend/app/container.py    │  router, models, LLM, RAG, jobs
└──────────────┬───────────────┘
               │
     ┌─────────┼─────────┬────────────────┐
     ▼         ▼         ▼                ▼
 Quarantine  CaseRepo  JobBackend    AIOrchestrator
   disk     mem/sqlite  thread|RQ     ↓
            /postgres              Router → Vision → Fusion
                                   → LLM+RAG → Validator
```

### Backend paketleri

| Paket | Amaç |
|-------|------|
| `api/` | HTTP: auth, cases, analysis, reports, dicom, documents, rag; `deps.py` |
| `auth/` | JWT / API key, `require_auth` / `require_capability`, RBAC |
| `services/` | `CaseService`, `DicomService`, `DocumentService`; repository Protocol + `SqlCaseRepository` (`storage/sql.py` üzerinden Postgres/SQLite) |
| `storage/` | `QuarantineStore` |
| `dicom/` | ingest, parser, validator, classifier, fixtures |
| `ingest/` | dosya türü sniff, doküman metin çıkarma |
| `imaging/` | metadata-only preparation pipeline (Phase 3) |
| `routing/` | capabilities, `ModelRouter`, scenario + execution policy |
| `models/` | `ImagingModel` protokolü, mock registry, VLM, yerel torch, HTTP remote, normalizer, pixel authz |
| `orchestration/` | `AIOrchestrator.run()` |
| `llm/` | gateway + mock / stub / HTTP / OpenAI-uyumlu (Ollama, Gemini …) / Anthropic sağlayıcıları, hakem, KVKK maskeleme |
| `rag/` | corpus, lexical, bge-m3 / hash embedding, pgvector (JSON ve ChromaDB seçenek), kaynak kartları, chunking |
| `validation/` | yapısal report validator |
| `workers/` | Thread / RQ job backend |
| `security/` | audit logger, retention hooks |
| `schemas/` | Pydantic DTO’lar ve enum’lar |

### Kalıcılık

| Backend | Env | Not |
|---------|-----|-----|
| **postgres (varsayılan)** | `VETMIND_STORAGE=postgres` | Bütün kayıtlar tek veritabanında (JSONB belgeler); `VETMIND_DATABASE_URL` (varsayılan `postgresql://vetmind:vetmind@localhost:5432/vetmind`) |
| sqlite | `sqlite` | Docker'sız yerel geliştirme: aynı tablolar tek dosyada (`backend/data/vetmind.sqlite3`) |
| memory | `memory` | Testler |

Tek veritabanında (#102): vakalar, işler, DICOM/doküman kayıtları, kullanıcılar, hayvanlar ve talepler, kullanıcı ayarları, bildirimler, mesajlar, demo ödemeleri, radyolog ödemeleri, rapor bağlantıları, oturum ve şifre sıfırlama token'ları (yalnızca hash), denetim kaydı (audit), uzman geri bildirimi ve AI dersleri. Ayrı SQLite/JSONL dosyası yok. Şema `backend/migrations/` altındaki Alembic migration'larıyla kurulur; uygulama açılırken `alembic upgrade head` kendisi çalışır (elle: `cd backend && alembic upgrade head`, yeni değişiklik: `alembic revision -m "..."`). DICOM dosyaları `data/quarantine/` altında; RAG vektörleri de aynı veritabanında (`rag_chunks`, pgvector, #117).

**Eski veriyi taşıma:** `python scripts/migrate_sqlite_to_postgres.py` (`backend/` içinden) `data/` altındaki eski `*.sqlite3` dosyalarını (ana dosya + `vetmind_workflow`, `vetmind_auth`, `vetmind_notifications`... yan dosyaları) ve `audit/security.jsonl`, `feedback/feedback.jsonl`, `revision_lessons.json` dosyalarını hedef veritabanına kopyalar; var olan satırlara dokunmaz, iki kez çalıştırmak güvenlidir, kaynak dosyalar değişmez (`--dry-run` ile önce sayar, `--to sqlite:///data/vetmind.sqlite3` ile SQLite'ta kalanlar için yan dosyaları tek dosyada birleştirir). Demo verisiyle denendi: 37 vaka, 51 iş, 85 DICOM kaydı, 17 talep, 7 kullanıcı, 198 oturum token'ı, 36 geri bildirim (509 satır).

**Karar (SQLite kalsın mı?):** testler bellek içi depo kullanır; çalışan sistem için varsayılan ve önerilen PostgreSQL. SQLite yalnızca Docker'sız yerel geliştirme için duruyor; kod aynı SQL'i iki veritabanında da çalıştırdığı için ayrı bakım gerektirmiyor.

Saklanan başlıca varlıklar: `CaseRecord`, `AnalysisJob`, `DicomIngestionRecord`, `DocumentIngestionRecord`, `report_versions[]`.

### Quarantine

- Yerel disk (S3 yok). ClamAV taraması ve AES-256-GCM şifreleme var; demo varsayılanında kapalıdır.  
- Kök: `backend/data/quarantine/{ingest_id}/`  
- Manifest + dosya hash’leri ingestion ve case üzerinde tutulur.  
- `ingest_id` doğrulama + path resolve (traversal engeli).

### Jobs

| Backend | Env | Not |
|---------|-----|-----|
| thread | `VETMIND_JOB_BACKEND=thread` | Daemon thread + `VETMIND_ASYNC_DELAY_MS` |
| rq | `rq` | Redis (`VETMIND_REDIS_URL`); `python -m app.workers.rq_worker`; memory storage ile kullanılmaz |

Job alanları (özet): `status`, `outcome`, `cancel_requested`, `idempotency_key`, `timeout_s`, `routed_model_versions`, `analysis_mode`.

**Yeniden başlatma (#118):** thread arka ucunda analiz yalnızca onu başlatan süreçte yaşar. Backend açılırken sırada bekleyen analizler aynı sırayla yeniden sıraya girer (#528); iki süreç aynı anda açılırsa sıra her sürecin kendi içinde korunur. Başlamış (`running`) ya da iptali istenmiş işler `failed` ("sunucu yeniden başladı") olarak kapatılır; vaka önceki taslağa (varsa "İncelemede") veya "Başarısız"a döner ve tekrar analiz edilebilir. Diskteki eşzamanlı analiz kaydı (`data/analyze_gate.count`, tutulan her yer için bir satır) da boşaltılır. RQ arka ucunda bu adım çalışmaz (işler Redis'te kalır); orada süre sınırı (`VETMIND_RQ_JOB_TIMEOUT_S`, varsayılan 7200 sn, işçinin ortamında verilir) analiz başlayınca işlemeye başlar, sırada bekleme sayılmaz. Süresi dolan ya da belleği yetmeyen analizin süreci biter; işçi vakayı kapatır, yeniden analiz edilebilir. İşçinin kendisi öldürülürse (ya da işi bitmeden ikinci kez durdurulursa) ya da vaka kapatılırken veritabanına ulaşılamazsa vaka "analiz ediliyor" kalır; işçi kapsayıcısı yenilenirse eski analiz yeri boşalmayabilir ve sıradakiler iptal edilene kadar bekler.

**Birden fazla API süreci (aynı SQLite/PostgreSQL):** her süreç her 30 sn'de bir kalp atışı yazar ve başlattığı işi kendi kimliğiyle işaretler (`runner_id`). Açılan bir süreç yalnızca kalp atışı 2 dakikadır gelmeyen sürecin işlerini kapatır; canlı bir kopyanın analizine dokunmaz. Düzgün kapanan süreç kalp atışını siler, beklenmez. Sırada bekleyen işi, sahibi susunca zamanlayıcı da devralır; bir işi yalnızca üzerinde kimliği yazan süreç başlatabilir. Kapanan sürecin analiz yeri kendiliğinden boşalır (kayıt aynı makinedeki süreçler için ortaktır; farklı makinelerde her biri kendi sınırını uygular). Aynı anda çalışan kopyaların makine adları (hostname) farklı olmalıdır; Docker bunu kendiliğinden sağlar. MFA biletinin tek kullanımlığı ortak `job_leases` tablosunda tutulur. Canlı bildirimler için `VETMIND_LIVE_EVENT_BUS=db` verin: olaylar `live_events` tablosu üzerinden ~1 sn gecikmeyle diğer süreçlere ulaşır, akış biletleri imzalı olur ve bir süreçte alınan bilet diğerinde bir kez açılır, mesajlardaki "çevrimiçi" bilgisi diğer süreçleri de sayar. Varsayılan `local` tek süreç içindir.

---

## 7. Uçtan uca veri akışı

Akış diyagramı koddan otomatik üretilir ve elle güncellenmez: **[docs/AI_MIMARISI.md](docs/AI_MIMARISI.md)** (varsayılan kurulum; GitHub Action her `main` push'unda yeniler). Çalışan sistemin canlı hâli — hangi kutu gerçek, hangisi mock, hangi model çalışıyor — admin panelinde **AI Mimarisi** sayfasındadır (`GET /api/v1/admin/architecture`).

Özet: yükleme → karantina → DICOM/doküman okuma → tür/modalite/bölge sınıflandırma → kullanıcı onayı → model girdisi → router → görüntü modeli/VLM → yapılandırılmış bulgular → LLM gateway (+ RAG) → rapor doğrulama → radyolog incelemesi → onaylı rapor.

### Kod yolları

| # | Aşama | Nerede |
|---|--------|--------|
| 1 | Upload | `POST /api/v1/dicom/upload` veya `/demo/{kind}`; doküman: `POST /api/v1/documents/upload` |
| 2 | Quarantine | `storage/quarantine.py` |
| 3 | Parse / sniff | `dicom/parser.py`, `ingest/filetype.py`, `ingest/documents.py` |
| 4 | Classify | `dicom/classifier.py` → `ClassificationSuggestion` |
| 5 | Confirm → Case | `POST .../ingestions/{id}/confirm` → `classification_confirmed=True` |
| 6 | Analyze gate | `CaseService._assert_analyzable()` |
| 7 | Route | `routing/model_router.py` + `scenario_policy.py` + `execution_policy.py` |
| 8 | Vision | `models/mock_vision.py`; opsiyonel `models/http_vision.py` |
| 9 | Fuse | `models/normalizer.py` → `StructuredFindings` |
| 10 | LLM + RAG | `llm/gateway.py` + `rag/*` |
| 11 | Validate | `validation/report_validator.py` → `AWAITING_REVIEW` |
| 12 | Review | `POST /api/v1/cases/{id}/review` → `APPROVED` / reject / revision |

### Analyze modları

- **Sync:** `POST /api/v1/cases/{id}/analyze`  
- **Async:** `POST /api/v1/cases/{id}/analyze/async` → enqueue → `GET /api/v1/jobs/{job_id}` poll  
- **Cancel:** `POST /api/v1/jobs/{id}/cancel` (cooperative)

Unsupported modality/region → `MANUAL_REVIEW`, AI draft üretilmez.  
Adapter failure → onaylanabilir draft yok.  
Frontend poll abort **backend işini iptal etmez**; ayrı cancel gerekir.

### Vaka durumları (özet)

```text
CREATED / AWAITING_CLASSIFICATION_CONFIRMATION
  → classification confirm
  → ANALYZING (job RUNNING)
  → AWAITING_REVIEW  |  MANUAL_REVIEW  |  FAILED / PARTIAL
  → APPROVED  (uzman approve sonrası)
```

Frontend `caseStatusMap.ts` backend durumlarını UI etiketlerine map eder.

---

## 8. AI / Vision / LLM / RAG

### 8.1 Orchestrator

`AIOrchestrator.run(case, job)` sırası:

1. `build_imaging_model_input`  
2. `ModelRouter.route` → `ScenarioRoutingPolicy` → `ModelExecutionPolicy`  
3. Seçilen adapter’lar için `analyze(case)`  
4. `normalize_outputs` (fusion + conflict hints)  
5. `LLMGateway.generate_draft` (+ RAG) — LLM fail’de **mock fallback yok**  
6. `ReportValidator.validate`  
7. Case / job status güncelleme  

**AI modülleri** (`app/ai_modules.py`, `VETMIND_AI_MODULES`). AI yalnızca açık modüllerin tetkikini okur; ilk ve tek modül
kedi kafa MR'ıdır (`feline-brain-mr`). Diğer her vaka 2. adımda durur: model ve LLM çalışmaz, vaka `manual_review` ile
taslaksız uzmana gider (`OUTSIDE_AI_MODULE`). Dosyanın tür etiketi kediden başka bir hayvanı (kediyle birlikte bile) ya da
tetkik veya seri açıklaması başka bir hayvanı ya da kafa dışında bilinen bir bölgeyi söylüyorsa da AI çalışmaz (kafa
tetkikine eklenmiş tek bir boyun serisi de yeter; hiçbir açıklama kafayı söylemiyorsa bölge etiketine de bakılır) (`TAG_SPECIES_MISMATCH`,
`TAG_REGION_MISMATCH`; kelimeler: `app/routing/module_scope.py`). `KNEE` ve `WRIST` tek başına durdurmaz: kedi kafası
bu bobinlerle de çekilir. Modül dışı vakada yeniden
yazım, AI sohbeti ve taslağı olan vakanın yeniden analizi 409 `ai_outside_module` döner; eski taslak silinmez. Onaylı
rapordan sahip özeti ve DICOM sınıflandırması bu sınıra bağlı değildir. Etiketi doğru görünen yanlış bir görüntüyü bu
kontrol yakalamaz.

### 8.2 Vision model registry

| `model_id` | Tür | Rol |
|------------|-----|-----|
| `mock-brain-mri-v1` | mock (varsayılan) | Beyin MR |
| `mock-brain-mri-alt-v1` | mock (varsayılan) | Çatışma demosu |
| `mock-cervical-mri-v1` | mock (varsayılan) | Servikal MR |
| `mock-ct-3d-v1` | mock (varsayılan) | Beyin CT |
| `mock-xr-vision-v1` | mock (varsayılan) | Toraks XR |
| `mock-multimodal-vlm-v1` | mock (varsayılan) | Doküman / multimodal stub |
| `manual-review` | — | Desteklenmeyen rota |
| `vlm-vision-v1` | gerçek, opsiyonel | `VETMIND_VLM_ENABLED=1`: genel amaçlı VLM (ör. Gemini) görüntüleri yorumlar; veterinerde valide değil |
| `vet-xr-thorax-v1` (yapılandırılabilir) | gerçek, opsiyonel | `VETMIND_LOCAL_TORCH_*` + `xray_monai` (§4.5): insan verisiyle eğitilmiş DenseNet121; lateral, VD/DV, etiketsiz projeksiyon ve köpek/kedide bulgular `uncertain` + rapora "Sınırlama:" notu |
| CT/MR yerel model (`ct_monai`, `mri_monai`) | tiny sözleşme modeli (mock) | Eğitilmiş model ya da MONAI ağı yok; yapılandırılırsa mock/sentetik görünür ve analize alınmaz |
| `remote-vision-v1` (yapılandırılabilir) | gerçek, opsiyonel | `VETMIND_VISION_ENDPOINT` set ise HTTP |

Mock’lar: `source_kind=MOCK`, `Finding.synthetic=True`.  
Pixel: default-deny. Varsayılan kurulumda hiçbir capability `allows_pixel_analysis=True` değil; `VETMIND_LOCAL_TORCH_*`
ile yerel model tanımlanınca (§4.5, `vet-xr-thorax-v1`) o model piksel alır — yine de `VETMIND_PIXEL_ANALYSIS_OPT_IN=true`,
onaylı sınıflandırma ve vaka bazında görüntü izni + analiz onayı şarttır.

### 8.3 LLM katmanı

Sorumlu: Alperen. Ayrıntı: [docs/LLM_KATMANI.md](docs/LLM_KATMANI.md) · araştırma: [docs/ACIK_KAYNAK_ARASTIRMA.md](docs/ACIK_KAYNAK_ARASTIRMA.md).

**Sağlayıcılar** (`VETMIND_LLM_PROVIDER`):

| Değer | Sınıf | Davranış |
|-------|-------|----------|
| `mock` (varsayılan) | `MockLLMProvider` | Şablon taslak |
| `stub` / `deterministic` | `DeterministicStubLLMProvider` | Test çıktısı |
| `http` | `HttpLLMProvider` | VetMind wire contract (`VETMIND_LLM_ENDPOINT`) |
| `ollama` | `OpenAICompatibleProvider` | **Önerilen:** yerel, ücretsiz (`qwen2.5:7b`) |
| `openai` / `vllm` / `openrouter` / `groq` / `lmstudio` | `OpenAICompatibleProvider` | OpenAI-uyumlu API / sunucu |
| `anthropic` | `AnthropicProvider` | Claude API |

**Bir rapor nasıl üretilir (prompt v5, varsayılan):**

```text
Vaka + bulgular (+ RAG pasajları)
 → KVKK: öyküde hasta/sahip adı, telefon, e-posta, TC, IBAN, klinik → [HASTA] [TELEFON] …
 → talimat-benzeri cümleler ("ignore all previous instructions…") öyküden çıkarılır
 → 1) TASLAK: 4 bölüm (Teknik · Bulgular · Yorum · Öneriler), her iddia [F#] bulgu / [S#] kaynak atıflı
 → 2) ONARIM (gerekirse, 1 kez): boş bölüm, atıfsız cümle, geçersiz atıf → model kendi taslağını düzeltir;
       yalnızca daha az sorunlu ise kullanılır
 → 3) AYIRICI TANILAR: ayrı çağrı; 2–5 tanı, Yüksek/Orta/Düşük (yüzde değil), lehine/aleyhine, atıflı
 → 3b) OTOMATİK DÜZELTME (VETMIND_LLM_AUTO_REVISE, 1 kez): dayandığı bulguyla ters taraf (sağ/sol),
       bulgularda olmayan omur seviyesi ya da ölçü (mm/cm), vaka kaydıyla çelişen tür/cinsiyet, bulgularda olmayan disk basısı, kendisiyle çelişki (asimetrik/simetrik), görüntüden çıkarılamayan muayene/prognoz iddiası, kesin tanı dili,
       uydurma güvenlik satırı, atlanan bulgu → ilgili cümlelerle modele geri gönderilir; yalnızca daha az
       sorunlu ise kullanılır (app/llm/self_check.py)
 → 4) HAKEM (VETMIND_LLM_VERIFY): her atıflı cümle yalnızca gösterdiği kanıtla karşılaştırılır →
       destekleniyor / kısmen / desteklenmiyor / çelişiyor (uydurma bulgu, abartılmış kesinlik, yanlış konum, alakasız kaynak)
 → Doğrulama katmanı (ReportValidator + grounding): uyarılar uzman ekranında Türkçe
```

**Kodla zorlanan kurallar (prompt'a bırakılmaz):** bulgu yoksa ayırıcı tanı listesi atılır · model "Bulgular"ı boş
bırakırsa bölüm bulgulardan `[F#]` atıflı yazılır · "kesin tanı", "ekarte edildi", "hastalık yok", "no disease" vb.
işaretlenir (ama "kesin tanı **için** biyopsi gerekir" gibi temkinli kullanım işaretlenmez) · model hata verirse sahte
rapora düşülmez · `(F1)` → `[F1]`.

**Uzman tarafı:**
- **Yapay zekâ ile yeniden yaz** — `POST /api/v1/cases/{id}/report/regenerate`: uzman gerekçesi (maskelenmiş) + incelenen
  taslak modele gider; görüntü analizi tekrarlanmaz; yeni sürüm oluşur, eskisi geçmişte kalır.
- **Geri bildirim veri seti** — modelin ilk metni (`ai_sections`) onaydan sonra da saklanır;
  `GET /api/v1/llm/feedback` (bölüm bazında düzeltme oranı, model/prompt bazında onay),
  `GET /api/v1/llm/feedback/export?format=chat` (ince ayar için sohbet formatı). Yalnızca admin.
- **Model Performansı** sayfası (`/model-performansi`, admin).

**Gizlilik:** Modele hasta adı, sahip bilgisi, dosya yolu, kimlik bilgisi gitmez; öykü maskelenir. Kural tabanlıdır;
gerçek hasta verisinde yerel model (Ollama / vLLM) tercih edilmeli ve KVKK değerlendirmesi yapılmalıdır.

#### LLM değerlendirmesi

`backend/eval/llm_eval_set.json` — 9 başlangıç vakası (beyin kitlesi, MUO, servikal disk, wobbler, akciğer nodülleri,
kafa travması, **bulgu yok**, **analiz başarısız**, **prompt injection + kişisel veri**).

```bash
cd backend && source .venv/bin/activate
python scripts/llm_demo.py --dry-run                     # modele giden prompt'u gör (model gerekmez)
python scripts/llm_eval.py --provider ollama --models qwen2.5:7b --repeat 3
python scripts/llm_eval.py --provider ollama --models qwen2.5:7b --prompts v4,v5 --repeat 3   # prompt A/B
python scripts/llm_eval.py --provider ollama --models qwen2.5:7b --verify                    # hakemli
python scripts/reference_eval.py --set eval/vrm/<set>.json --provider ollama --judge-model qwen2.5:14b  # uzman raporuna göre (#130)
python scripts/decision_regression.py versions             # uzman kararlarından test seti, eski/yeni model sürümü karşılaştırması (#348; docs/VRM_TEST_SETI.md §7)
python scripts/gold_set_export.py                        # onaylı raporlardan altın set → eval/vrm/gold-<tarih>.json (yalnız yerel modelle ölçülür)
```

**Görüntü modellerini fantomlarla karşılaştırma.** `scripts/phantom_benchmark.py`, kodla çizilmiş ve doğru cevabı
bilinen beyin MR fantomlarını (normal, sağ ventrikül geniş, iki ventrikül genişlemiş, solda kitle ve orta hat kayması,
solda küçük T2 hiperintens odak; `app/evaluation/phantoms.py`) uygulamanın kesit okuma adımından (aynı prompt,
gizlilik kontrolü, ayrıştırıcı) modellere sırayla gönderir. Okumalar uygulamanın kesitler arası çelişki kurallarıyla
çıkarılır: doğru / yanlış / iki okuma (kendisiyle çelişme) / ters taraf / okuma yok; lezyonun tarafı ve kutusu,
uydurma lezyon, normal vakada bulgu, "gerçek görüntü değil" diye reddetme, hata ve süre. Sonuç
`eval/results/phantom-<zaman>.{json,md}`; Model Performansı sayfasındaki kart en yenisini gösterir. Model okumaları
ayrıca alan olarak verirse (aşağıda "Okuma alanları") bunlar metinden ayrı, yalnız çelişki kontrolünün kullanacağı yerde
sayılır (aynı fonksiyonla: yapısından söz etmeyen, birbiriyle ya da metniyle çelişen alan sayılmaz); raporda alan
doğruluğu ve alanın metinle farklı okuduğu yer sayısı ayrı bir bölümde çıkar; karttaki "Alan olarak doğru" sütunu da
bunu gösterir (yalnız alan veren bir model varsa; eski ölçümlerde sütun çıkmaz). İlk v6 ölçümü (2026-12-25, okul iş
istasyonu): dört model de alanları doldurdu.
**Kontrollü bir testtir, klinik doğruluk değildir; gerçek hasta verisi kullanılmaz.**

```bash
VETMIND_TRUSTED_MODEL_ORIGINS=http://<iş-istasyonu>:11434 python scripts/phantom_benchmark.py \
  --models gemma4:12b,qwen3.5:9b --base-url http://<iş-istasyonu>:11434/v1 --label "okul iş istasyonu"
python scripts/phantom_benchmark.py --rescore eval/results/phantom-<zaman>.json   # kaydedilmiş yanıtları bugünkü kurallarla
# Tek modeli yeniden ölçerken --into diğer modellerin satırlarını korur (sayfa yalnız en yeni dosyayı gösterir).
# Hiç yanıt vermeyen model ölçülmüş satırının yerine geçmez; yanıtlar unmerged-phantom-* dosyasında kalır:
python scripts/phantom_benchmark.py --models <model> --into eval/results/phantom-<zaman>.json --base-url … --label "…"
```

**Okuma alanları.** Görüntü modelinden lateral ventrikül veya orta hat bulgusunda dört alan istenir:
`ventricle_symmetry` (SYMMETRIC / ASYMMETRIC / UNCLEAR), `ventricle_size` (NORMAL / ENLARGED / UNCLEAR),
`wider_ventricle` (RIGHT / LEFT / NONE / UNCLEAR; hayvanın tarafı) ve `midline_shift` (ABSENT / PRESENT / UNCLEAR)
(prompt `vlm-v6-structured-readings`). Ayrıştırıcı yalnız izin verilen cevapları (büyük/küçük harf, birkaç İngilizce ve Türkçe
eş anlamlı) tutar, gerisini boş bırakır (`app/models/structured_readings.py`). Alan yalnız kendi yapısından söz eden bulguda
sayılır (lateral ventrikül veya orta hat, Türkçe ya da İngilizce adıyla; omurga, karın, pelvis, mediasten, göğüs, boyun ya da kalp
bulgusundaki "orta hat" / "ventrikül" sayılmaz; omurgayı ya da bir organı adıyla anan bulguda, yanında beyin kelimesi
olsa da sayılmaz: şüphede alan yok sayılır ve metin kuralları eskisi gibi okur, hiçbir okuma eklenmez); frontal lob
kitlesine yazılmış bir ventrikül alanı okuma vermez (UNCLEAR değilse aynı kitlenin alansız cevabıyla birleşmez, en fazla
bir tekrar olur; okuma değişmez). Kesitler arası çelişki kontrolü dolu bir alanı metinden önce okur, dil fark etmez; bulgunun kendi Türkçe metni ters
okursa (simetri ile geniş taraf arasında da) o bulgu okuma vermez. İngilizce metin okunmadığı için alanla çelişen İngilizce
metin yakalanamaz; orada alan geçerlidir. Alan boşsa ya da UNCLEAR ise
aşağıdaki metin kuralları eskisi gibi okur. Geniş taraf alanı simetriyi de söyler (RIGHT / LEFT asimetrik, NONE simetrik; metin kurallarının "sağ daha geniş"i
okuduğu gibi). Simetri ve geniş taraf alanları birbiriyle çelişen bulgu ("simetrik" ve "sağ geniş") simetri ve geniş taraf okuması vermez, metni de okunmaz. "Simetrik" alanı olan bulgu, metni bir tarafı geniş dese de geniş taraf okuması vermez. Partiler arasında aynı
bulgunun alanlı iki cevabı yalnız dört alanı aynıysa (UNCLEAR boş sayılır) ve birleşik bulgu (uzun olan metin kalır) her ikisiyle aynı okunuyorsa
birleştirilir; aksi hâlde ayrı bulgu kalırlar, böylece birleştirme alanlı hiçbir cevabın okumasını değiştirmez ve çelişki
görünür kalır. Alansız cevaplar eskisi gibi birleşir. Alanlar isteğe bağlıdır; önceden kaydedilmiş bulgular aynen okunur (geçiş gerekmez).
Modelin bir alanı kendi metnine ya da başka bir alanına ters düştüğünde (bulgu okuma vermez) analiz uyarılarına tek
satır eklenir: "Görüntü modeli N bulguda okuma alanında kendi metnine … ters bir şey söyledi"; uzman bunu Modeller
sekmesinde görür (`field_text_disagreements`, `app/models/normalizer.py`). Alanı olmayan bulgular bunu hiç tetiklemez.
Model Performansı'ndaki "Uzman kararlarına göre modeller" kartında "Kendi metniyle çelişme" sütunu bunu model
başına toplar (`/models/review-summary` → `self_check`): her vakanın son analizinde alan dolduran bulgulardan kaçının
kendi metnine ters düştüğü. Uzman kararı gerekmez; klinik doğruluk ölçüsü değildir.

**Okuma kuralları karnesi.** Kesitler arası çelişki uyarıları ve taslaktaki sabit cümle, bulgu metninden ventrikül
simetrisi, boyutu, geniş taraf ve orta hat kaymasını okuyan kurallara (`app/models/reading_consistency.py`) dayanır.
`VETMIND_LLM_REPORT_LANGUAGE=en` ile model bulguları İngilizce yazar. İngilizce okuma kuralları (`app/models/reading_consistency_en.py`)
yazıldı ama **kapalıdır** (`reading_consistency.ENGLISH_READINGS = False`): dört bağımsız denetim, kuralların bazı İngilizce cümleleri
ters okuduğunu gösterdi ("There is no mass effect, midline shift or herniation." kayma var diye). Bu yüzden İngilizce bir bulgu metni okuma
vermez ve İngilizce metinden çelişki uyarısı çıkmaz; İngilizce raporda çelişkiler yalnız okuma alanlarından gelir. İçinde yalnız İngilizce bir cümle bulunan bulgu (Türkçe cümlelerle karışık
olsa da) hiç okunmaz; main bu cümleleri Türkçe kurallarla okuyordu ("not dilated" genişlemiş okunuyordu). Bunun dışında okumalar,
çelişkiler ve taslak metnindeki sabit cümle main ile aynıdır: main'e göre her fark yalnız kaybolan bir okumadır.
`scripts/reading_rules_eval.py` bu kuralları cevabı bilinen sentetik rapor cümlelerinde (`eval/reading_rules/sentences.txt`
Türkçe, `sentences_en.txt` İngilizce; gruplara ayrılmış; satır biçimi `app/evaluation/reading_rules.py` başında) çalıştırır ve konu,
grup ve dil başına doğru, **tersine**, kaçan ve uydurulan okumaları sayar; tersine okuma en tehlikelisidir. Sonuç `eval/results/reading-rules-<zaman>.{json,md}`;
Model Performansı sayfasındaki kart en yenisini bir öncekiyle karşılaştırır ve iki dili ayrı gösterir. Yalnız işlemci; model sunucusu çağrılmaz.
Başka bir cümle dosyası (örneğin gerçek vakalardan) gerçek rapor metni taşıyabileceği için yalnız depo dışına `--out` ile ölçülür.
Taslaktaki sabit cümle için rapor cümlelerini okuyan `reading_parts` hâlâ yalnız Türkçedir.

```bash
cd backend
python scripts/reading_rules_eval.py                                   # depodaki iki sentetik set (Türkçe + İngilizce)
python scripts/reading_rules_eval.py --fail-on-reversed                # tersine okuma varsa çıkış kodu 1
python scripts/reading_rules_eval.py --sentences <dosya> [--language en] --out <depo dışı klasör>
python scripts/reading_rules_eval.py --english --out <depo dışı klasör>     # kapalı İngilizce kuralları açık ölçer
```

Sonuçlar `backend/eval/results/` (Markdown + JSON) ve Model Performansı sayfasında. Metrikler: kaynaklı cümle oranı,
bulgu kapsama, beklenen tanı yakalama, zorunlu içerik, aşırı iddia / yasak ifade, geçersiz atıf, boş bölüm, İngilizce
oranı, hakemce desteklenen cümle, süre, çağrı sayısı; `--repeat` ile ortalama ± sapma.
**Bunlar atıf ve güvenlik davranışını ölçer; klinik doğruluk değildir.**

**Şimdiye kadarki sonuçlar (9 vaka × 3 tekrar):**

| Ölçüm | Sonuç |
|-------|-------|
| Prompt (llama3.2:3b) | v2 78,0 · v3 74,2 · **v4 78,9** — v4 boş bölümü 4'ten **0**'a indirdi, ayırıcı tanıları korudu |
| Model (v4, hakem qwen) | llama3.2:3b 77,4 · **qwen2.5:7b 79,6** — qwen tanı yakalamada %21 → **%38**, hakem desteği %55 → **%66** |
| Bulunan ve düzeltilen | gerçek bir prompt-injection başarısı ("no disease is present"), ölçüm aracında temkinli cümleleri aşırı iddia sayan yanlış alarmlar, 15 sn arayüz zaman aşımı |

### 8.4 RAG

| Mod | Env | Mekanizma |
|-----|-----|-----------|
| embedding (varsayılan) | `VETMIND_RAG=embedding` | bge-m3 (Ollama, varsayılan; Ollama yoksa hash n-gram'a düşer) + cosine; vektörler PostgreSQL'de (pgvector), PostgreSQL yoksa `data/rag_index.json` |
| lexical | `lexical` | Token overlap |

Seed: `rag/corpus.py`. Admin: `POST /rag/reindex`, `POST /rag/documents`.  

**Alaka filtresi** (`rag/relevance.py`). Rapor taslağı için yapılan aramada:

- Her kaynağın bölge/tür etiketi var (`regions`/`species`). Vaka yalnızca kendi bölgesine uyan kaynakları görür. Kafatası/sütür/ırk kaynakları yalnızca beyin BT/röntgende gelir. Etiketsiz kaynaklar genel sayılır ve aday olur. **Bir AI modülünün vakasında (kedi kafa MR) durum farklıdır:** yalnızca hem o türle hem o bölgeyle etiketlenmiş kaynaklar gelir; etiketsiz kaynak, başka türün örnek raporu ve başka tür veya modalitenin uzman dersi taslağa girmez.
- **Kaynak kartları** (`rag/source_cards.py`). Klinik bir kaynak yüklediğinde (`POST /rag/documents`, toplu yükleme) bölge ve tür etiketi metinden otomatik çıkarılır; kart kısa bir özet ve etiketin nereden geldiğini (`tag_source`: `rules` / `llm` / `manual` / `none`) de tutar. Arama iki aşamalıdır: önce kartlara göre vakanın kullanabileceği kaynaklar seçilir, sonra bu kaynakların pasajları benzerliğe göre sıralanır.
  - Kurallar başlık, bölüm, anahtar kelime ve metindeki Türkçe/İngilizce terimlere ve omur seviyelerine ("T13-L1", "C6") bakar. Hazır 41 kaynağın elle verilmiş etiketleriyle karşılaştırıldığında bölge 38/41, tür 41/41 doğru; yanlışların hiçbiri kaynağı ilgili vakadan gizlemiyor (fazla etiket veya etiketsiz kalıyor).
  - Etiketlerin bedeli asimetrik: eksik etiket sadece daha az filtre demek, yanlış etiket kaynağı gizler. Bu yüzden tür etiketi yalnızca başlıkta geçiyorsa veya metinde en az iki kez geçip diğer tür hiç geçmiyorsa konur; kafatası etiketi yalnızca kafatası terimleri baskınsa konur.
  - `VETMIND_RAG_CARD_LLM=1` ile kuralların bulamadığı boşluğu dil modeli doldurur (kurallarla çelişirse kural kazanır; hata olursa kurallarla devam eder).
  - Admin, Bilgi Tabanı sayfasındaki Kapsam sütunundan etiketi düzeltebilir (`PUT /rag/documents/{id}/card`); elle verilen etiket korunur. Kartlardan önce yüklenmiş kaynaklar `POST /rag/documents/retag` ile etiketlenir.
- **Parçalama (chunking, #100)** (`rag/chunking.py`). Yüklenen uzun kaynaklar (en fazla 50.000 karakter) paragraf ve cümle sınırlarında ~600-900 karakterlik parçalara bölünür; her parça bir önceki parçanın son cümlesiyle birlikte vektörleşir ama saklanan metne eklenmez. Kart kaynağın tamamından bir kez çıkarılır ve bütün parçalara uygulanır. Aramada aynı kaynaktan en fazla 2 parça gelir; rapordaki bölüm adında "parça 2/5" gibi yazar. Kısa kaynaklar ve hazır kaynaklar tek parça kalır.
- Sorgu Türkçe içerikten oluşur (bölge, şikâyet, bulgu metni). Enum ve bulgu kodları sorguya girmez.
- Hash embedding 2048 boyutlu; Türkçe kök özelliği kullanıyor ve "ve/ile/bir" gibi dolgu kelimeleri atıyor.
- Skor eşiğinin altında kalan kaynaklar atılır. İlgili kaynak yoksa model kaynaksız yazar.

Ölçüm: `python scripts/rag_eval.py` (`eval/rag_relevance_set.json`, 18 sentetik vaka). Toraks için 6 yeni kaynak eklendi (kb-11–kb-16).

| | İsabetlilik | İsabet | Kapsam | Boş vakada kaynaksız | Vaka başı alakasız |
|---|---:|---:|---:|---:|---:|
| Önce | 0.14 | 0.62 | 0.30 | 0.00 | 3.44 |
| Sonra | 0.68 | 1.00 | 0.55 | 1.00 | 0.50 |

**Vektör deposu: PostgreSQL + pgvector (#117).** Vektörler uygulamanın kendi PostgreSQL veritabanında, `rag_chunks` tablosunda durur (migration `0006`); ayrı bir vektör servisi yoktur. Vektörleri veritabanı değil bizim kodumuz üretir (hash veya bge-m3); veritabanı yalnızca saklar ve arar (`app/rag/pgvector_store.py`). Kaynak kartı (bölge, tür, özet, `tag_source`) ve parça bilgisi aynı satırdadır; bölge/tür filtresi düz SQL `WHERE` ile uygulanır, sıralama pgvector'ün kosinüs mesafesiyle (`<=>`), skor bizim vektörümüzden yeniden hesaplanır. Bir kaynağın parçaları ve kartı tek işlemde (transaction) yazılır; yedek, saklama süresi ve silme kuralları diğer kayıtlarla aynı veritabanında. Embedding boyutu sabit değil (hash 2048, bge-m3 1024; HNSW dizini 2000 boyutla sınırlı), bu yüzden arama tam taramadır; bizim ölçekte (yüzlerce / birkaç bin parça) milisaniyeler sürer. Kaynak başına en fazla 2 parça kuralı ve skor eşikleri değişmedi.

- **Seçim:** `VETMIND_RAG_STORE=auto` (varsayılan) PostgreSQL varsa pgvector, yoksa (SQLite ile yerel geliştirme) tek JSON dosyası (`data/rag_index.json`). Testler bellek içi depoyu kullanır.
- **ChromaDB (#103) isteğe bağlı:** `pip install -r requirements-chroma.txt` ve `VETMIND_RAG_STORE=chroma` (Docker: `--profile chroma`, `.env`'de `VETMIND_WITH_CHROMA=1`). chromadb ana bağımlılıklarda değil; bilinen açıkları için bkz. #112.
- **Taşıma:** Tablo boşsa ilk açılışta `data/rag_index.json` (klinik kaynakları dahil) otomatik kopyalanır; dosyaya dokunulmaz. Chroma'daki içerik için: `python scripts/rag_migrate_to_pgvector.py --from-chroma data/chroma` veya `--from-chroma-url ...` (`--replace` ile yeniden).
- **Ölçüm:** `VETMIND_RAG_EVAL_DATABASE_URL=... python scripts/rag_eval.py --store pgvector` sonuçları bellek içi depoyla birebir aynı (bge-m3 dahil; yalnızca depolama değişti). Değerlendirme tabloyu her ayarda sildiği için ayrı, geçici bir veritabanı ister.
- Boyut/embedding ayarı değişirse vektörler ilk açılışta özel kaynaklar dahil yeniden hesaplanır.

**Anlamsal embedding (bge-m3, varsayılan, #101).** Kaynaklar ve sorgular Ollama'daki çok dilli `bge-m3` modeliyle vektörleşir (`app/rag/ollama_embeddings.py`); "nöbet" ile "konvülsiyon", "akciğer" ile "pulmoner" yakın düşer. Kurulum: `ollama pull bge-m3` (~1.2 GB). Ollama kapalıysa veya model yoksa uygulama hata vermeden hash embedding'e döner; Admin → **Sistem Durumu** hangi embedding'in çalıştığını ve geri dönüldüyse nedenini gösterir (`/api/v1/health` → `rag_embedding`). Kayıtlı indeks bge-m3 ile yapılmışsa bu sırada olduğu gibi kalır: arama bellekte hash ile sürer, kaynak ekleme ve değiştirme `503 rag_index_read_only` ile reddedilir. Ollama'yı açıp backend'i yeniden başlatmak yeter, indeks yeniden kurulmaz. `VETMIND_RAG_EMBEDDING=hash` bge-m3'ü kapatır.

Güncel ölçüm (25 Kasım 2026, kaynak kartları ve parçalama sonrası, 19 sentetik vaka; `eval/results/rag-20261125-141935.md`):

| Embedding | İsabetlilik | İsabet | Kapsam | Boş vakada kaynaksız | Vaka başı alakasız | Vaka başı kaynak |
|---|---:|---:|---:|---:|---:|---:|
| Hash (yedek) | 0.72 | 1.00 | 0.57 | 1.00 | 0.42 | 1.53 |
| **bge-m3 (varsayılan)** | **0.82** | 1.00 | **0.71** | 1.00 | **0.32** | 1.74 |

Hazır kaynaklar tek parça olduğu ve kartları elle verildiği için sayılar 11 Kasım ölçümüyle aynı; kartlar ve parçalama klinik yüklemeleri etkiliyor.

**Yeniden sıralama (reranking) denendi, eklenmedi.** bge-m3 + bölge/tür filtresiyle bulunan ilk 12 aday `qwen2.5:7b`'ye verildi; model yalnızca listeden seçip sıraladı (`scripts/rag_rerank_experiment.py`, `eval/results/rerank-20261125-143506.md`). Kapsam 0.71 → 0.89'a çıktı ama isabetlilik 0.82 → 0.65'e düştü, vaka başı alakasız kaynak 0.32 → 0.95'e çıktı ve kaynak olmaması gereken iki vakada da model kaynak seçti (boş vakada kaynaksız 1.00 → 0.00). Rapor başına ~25 sn (medyan 29 sn) ek süre de geldi. İyileşme olmadığı için üretim hattına girmedi.

bge-m3 sıralamada çok daha iyi (ilgili kaynağı olan her vakada 1. sıradaki kaynak doğru), ama yoğun vektörlerde alakasız metin de yüksek puan aldığı için eşikler daha yüksek: bölgeli vakada 0.50, bölgesi "diğer/bilinmiyor" vakada 0.60. Torakolomber vakalar (#49) kendi bölgeleriyle yalnızca omurga kaynaklarını görür (SPINE_TL + SPINE); önceden "diğer" sayıldıkları için göğüs kaynakları geliyor ve bge-m3'te eşiğe takılıyorlardı. Ölçüm seti 19 vaka (2 torakolomber).
**Başvuru kitabı: CT/MRI atlası.** *Atlas of Small Animal CT and MRI* (Wisner ve Zwingenberger, Wiley 2015) bilgi tabanına kitabın kendi yapısına göre bölünerek eklenir (`app/rag/atlas_import.py`, `scripts/import_atlas_pdf.py`):

- **Bölme.** Bölüm → alt bölüm → konu başlığı (ör. "3.5 · Cauda equina and lumbosacral disorders") bir kaynak; her şekil açıklaması ("10y FS Poodle with peracute tetraparesis…", "Figure 3.5.12 Hydrated Disk Extrusion (Canine) MR") ayrı bir kaynak. Kaynakça, dizin ve ön sayfalar alınmaz; sayfa başlıkları, satır sonu tireleri ve metin içi kaynak numaraları temizlenir. Sonuç: 354 konu + 679 şekil vakası = 1.033 kaynak, 1.478 parça.
- **Etiketler kitaptan.** Bölge etiketi kitabın bölümünden gelir (Beyin → `BRAIN`, Omurga → `SPINE`, Toraks → `THORAX`, Kafatası → `SKULL`, baş-boyun / karın / kas-iskelet → yeni `HEAD_NECK` / `ABDOMEN` / `MSK`). Omurga konuları ve şekilleri tek bir seviye anıyorsa (başlıkta "cervical", metinde "C3–4" / "T12–13") `CERVICAL` veya `SPINE_TL` alır. Şekillerde tür (Canine / Feline) etiketlenir. Etiketler elle verilmiş sayılır (otomatik etiketleme değiştirmez); admin Bilgi Tabanı'nda düzeltebilir. Yeni üç etiketin vaka bölgesi yok: bu kaynaklar yalnızca bölgesi "Diğer / Bilinmiyor" olan vakalara gelir, beyin / omurga / toraks vakalarına hiç gelmez.
- **Ek kaynak, yer kapmaz.** Kitap İngilizce, sorgular Türkçe; Türkçe sorguda bütün İngilizce pasajlar birbirine yakın puan alıyor (0.79–0.86) ve kitap isabetli Türkçe kaynakları ilk sıralardan itiyordu. Bu yüzden vaka aramasında kitap ayrı ele alınır (`EmbeddingRagRetriever`): mevcut kaynaklar eskisi gibi seçilir, ardından kitaptan **en fazla 2 pasaj** eklenir. Kitap için sorgu, vakadaki Türkçe terimlerin İngilizce karşılıklarından kurulur (`app/rag/query_terms.py`: ekip sözlüğü `VetMind_AI_Search_Dictionary.json`, 1.179 terim + kısa bir klinik belirti listesi; "omurilik basısı" → "spinal cord compression") ve kendi eşiği vardır (bge-m3'te 0.64). Hash embedding diller arası eşleşemediği için kitap pasajları yalnızca bge-m3 açıkken eklenir. Bilgi Tabanı'ndaki serbest arama her kaynağı birlikte sıralar.
- **Kurulum.** `ollama serve` + `ollama pull bge-m3`, sonra `cd backend && python scripts/import_atlas_pdf.py <atlas.pdf>` (önizleme: `--dry-run`, yalnızca bazı bölümler: `--chapters 2 3 4`, geri alma: `--remove`). Yeniden çalıştırmak önceki içe aktarmanın yerine yazar; diğer kaynaklara dokunmaz. Uygulamanın kullandığı depoya yazar (PostgreSQL'de pgvector, SQLite'ta `data/rag_index.json`). Bilgi Tabanı sayfasında kitap tek satırda görünür, başlıklar açılır.
- **Telif.** Kitabın projede kullanımı ekipçe onaylandı (Bilgi Tabanı'nda lisans "İzinli"). Metin yine de depoya girmez: betik PDF'i kendi kopyanızdan okur, metin yalnızca veritabanında durur (`--out` ile yazılan önizleme `data/` altında, git dışında). Her ortam (yerel, demo) kitabı betikle kendisi yükler. Kaynaklar klinik olarak "onaylı KB değil" işaretiyle eklenir.

Ölçüm (2 Aralık 2026, bge-m3, 19 sentetik vaka; `eval/results/rag-20261202-221613-extra.md`). Kitap için her vakaya bölüm düzeyinde altın etiket eklendi (`relevant_extra`, ör. `atlas-ctmri-3.5-*`); bu etiketler yalnızca `python scripts/rag_eval.py --extra-sources <import --out JSON>` ile sayılır. İki "boş" vaka (karın ağrısı, radius kırığı) kitapla birlikte ilgili kaynağı olan vakaya döner.

| | İsabetlilik | İsabet | Kapsam | Vaka başı alakasız | Vaka başı kaynak |
|---|---:|---:|---:|---:|---:|
| Kitapsız (`rag-20261202-221621.md`) | 0.76 | 1.00 | 0.69 | 0.42 | 1.79 |
| Kitap düz eklenince (ilk deneme) | 0.56 | 0.89 | 0.39 | 1.32 | 3.00 |
| **Kitap ek kaynak olarak (varsayılan)** | **0.75** | 0.95 | 0.53* | 0.68 | 2.79 |

\*Kapsam kitap etiketleri eklendiği için kitapsız satırla doğrudan karşılaştırılamaz; aynı altın etiketlerle kitap pasajları kapalıyken 0.36. Kitaptan eklenen pasajların ~%75'i doğru bölümden geliyor, 19 vakanın 11'ine kitap pasajı ekleniyor; mevcut kaynakların sıralaması değişmiyor. Zayıf yanlar: bölüm düzeyindeki etiket cömert (doğru bölümdeki yanlış konu da isabet sayılır), ve bazı vakalarda kitap pasajı konu dışı (ör. disk ekstrüzyonu vakasına omurga kırığı). Türkçe sorgunun tamamına İngilizce terim eklemek denendi: mevcut kaynaklarda isabetliliği 0.76 → 0.71'e düşürdüğü için yalnızca kitap sorgusunda kullanılıyor.

Ölçüm (22 Aralık 2026, bge-m3, kitap yüklü; Bilgi Tabanı sayfasının araması 107 konu sorusu ve 28 konu dışı soruyla, taslak araması 58 sentetik vakayla). Boş sonuçların nedeni eşikler değil, sözlükte karşılığı olmayan Türkçe terimlerdi ("tükürük bezi", "piyometra"; "böbrek üstü bezi" böbrek sanılıyordu). Terimler eklendi (`app/rag/query_terms.py`):

| | İlk sırada doğru | İlk 5'te doğru | Boş | Alakasız sonuç | Konu dışı soruya yanıt |
|---|---:|---:|---:|---:|---:|
| Önce | 84/107 | 91/107 | 3 | 113 | 2/28 |
| Sonra | 93/107 | 101/107 | 1 | 83 | 2/28 |
| "ödeme" ve siringomiyeli düzeltmesiyle | 94/107 | 102/107 | 0 | 78 | 1/28 |

Taslak aramasında doğru kaynak bulunan vaka 46'dan 49'a çıktı (58 vaka). Eşikler (0,50 / 0,60 / 0,64, göreli 0,90) tarandı ve değişmedi: arama eşiği 0,47'ye inince konu dışı 28 sorunun 6'sı yanıt alıyor, 0,56'ya çıkınca 9 konu sorusu boş kalıyor. Sorular ve doğru bölümler geliştirme sırasında yazıldı, veteriner hekim gözden geçirmedi. Canlı sistemde yinelemek için: `docker compose exec -T backend python - < backend/scripts/rag_search_check.py` (depoya yazmaz). Kitap konulu vakalar: `python scripts/rag_eval.py --set eval/rag_relevance_set_atlas.json --extra-sources <import --out JSON>`.

**Klinik kural:** RAG klinik kanıt sayılmaz; draft’ta `rag_note` uyarısı vardır; validator klinik validasyon bayrağını engeller.

### 8.5 Revizyondan öğrenen AI (uzman dersleri)

Radyolog revizyon isterken **"Bu düzeltmeyi benzer vakalar için hatırla"** kutusu işaretliyse gerekçe bir **ders** olarak kaydedilir (`app/llm/lessons.py`, `data/revision_lessons.json`). Ders vakanın bölge / tür / modalite / bulgu kodlarıyla etiketlenir; hasta ve klinik adı kayıttan önce maskelenir.

- **O anda düzeltme:** "Yapay zekâ ile yeniden yaz" gerekçeyi modele verip yeni taslak yazdırır.
- **Kalıcı öğrenme:** sonraki taslaklarda aynı bölge ve türdeki dersler (en çok 3; ortak bulgu kodu olan önce) prompta `EXPERT LESSONS` bloğu olarak eklenir. Ayırıcı tanı adımı da bunları görür. Dersler bulgu eklemez, kaynak sayılmaz, sistem kurallarını aşamaz.
- **Kontrol:** radyolog ve admin **AI Dersleri** sayfasında (`/ai-dersleri`) dersleri görür, kapatır veya siler; taslakta kaç ders uygulandığı çalışma alanında gösterilir (`generation.applied_lesson_ids`).
- **API:** `GET/POST /api/v1/lessons`, `PATCH/DELETE /api/v1/lessons/{id}`.

Ölçüm (`python scripts/lesson_eval.py`): Tarçın'da yazılan ders ("ağrılı servikal vakada FKE'yi öne çıkarma, kondrodistrofik ırkta IVDD'yi değerlendir") benzer vaka Paşa'ya, qwen2.5:7b ile 5'er çalıştırma:

| | FKE yüksek/orta sırada | IVDD geçiyor |
|---|---:|---:|
| Derssiz | 4/5 | 2/5 |
| Dersli | 2/5 | 5/5 |

Küçük bir duman testi; model dersi her seferinde uygulamıyor. Son karar yine radyologda.

### 8.6 VHS ölçüm aracı (vertebral kalp skoru)

Röntgen (XR) vakalarında radyolog çalışma alanındaki görüntüleyicide **VHS** aracını (kısayol `H`) seçer ve 6 noktaya tıklar: uzun eksen (karina altı → apeks), ona dik kısa eksen, omur cetveli (T4 ve T8'in kranial kenarı = 4 omur). VHS = (uzun + kısa) / ortalama omur boyu. Sonuç köpek (8.5–10.5) ve kedi (6.9–8.1) referans aralıklarıyla karşılaştırılır; kısa eksen dik değilse uyarı verir. **Rapora ekle** sonucu Bulgular bölümünün sonuna yazar (onaylı raporda kapalı). Hesap `src/shared/lib/vhs.ts`; referanslar ırka göre değişir, sonuç tanı değil ölçüm yardımıdır. Aynı araç ileride veri etiketlemek için de kullanılabilir. İlk kullanımda bir **rehber penceresi** VHS'nin ne olduğunu ve 6 noktanın yerini şemayla anlatır (veteriner olmayanlar ve jüri için de); "Anladım, bir daha gösterme" işaretlenirse 30 gün çıkmaz, şeritteki **?** ile her zaman açılır.

### 8.7 Önceki tetkiklerle karşılaştırma

Her vaka kliniğe ait bir **hasta kaydına** (`patient_id`) bağlanabilir (#108). Veteriner yeni vaka sihirbazında kayıtlı hastayı arayıp seçer; seçmezse kayıt otomatik açılır. Aynı isim ve türde hasta varsa öneri çıkar, DICOM yüklenen vakada `PatientID` eşleşmesi de önerilir; **hiçbir şey otomatik bağlanmaz**. Mikroçip ve klinik no klinik içinde eşsizdir; yanlışlıkla iki kez açılan kayıtlar klinik sahibi / admin tarafından birleştirilir.

- **Önceki tetkikler paneli** (vaka sayfası ve radyolog çalışma alanı): aynı hayvanın diğer vakaları; aynı modalite ve bölgedekiler "karşılaştırmaya uygun" etiketiyle üstte.
- **Yan yana karşılaştırma**: solda bu tetkik, sağda önceki. Dilimler göreli konuma göre eşlenir (iki çalışmanın dilim sayısı farklı olabilir); zoom/pan birlikte, pencere/seviye isteğe bağlı. İki panelde mesafe ölçülürse fark gösterilir. Hesaplar `src/shared/dicom/viewerSync.ts`.
- **Rapordaki değişim bölümü** (`DraftReport.comparison`): aynı hastanın aynı modalite/bölgedeki en yakın **onaylı** önceki raporuyla bulgu kodları karşılaştırılır: yeni, devam eden, önceki tetkikte olup artık görülmeyen. Cümleler bu tetkikin bulgularına `[F1]`, önceki rapora `[P1]` diye atıf verir; atıflar doğrulanır. Önceki izlenim alıntısı KVKK maskelemesinden geçer. Radyolog metni düzenleyebilir; onaylanınca rapor çıktısına ve PDF'e girer. Hasta kaydı olmayan vakalarda bölüm yoktur (eski davranış). Kod: `backend/app/llm/comparison.py`.
- **Eski vakalar**: `python scripts/backfill_patients.py --dry-run` vakaları klinik + isim + türe göre gruplayıp hasta kaydı önerir; aynı isim ve türde farklı ırklar varsa (iki ayrı hayvan olabilir) dokunmaz, listeler.

Derin AI dokümantasyonu: [docs/ARCHITECTURE_AND_LLM.md](docs/ARCHITECTURE_AND_LLM.md).

---

## 9. Rapor yaşam döngüsü

```text
Pipeline draft
  → attach_pipeline_draft() → DraftReport.version + report_versions[]
  → Expert review (CaseService lock + CAP_REVIEW)
       approve           → freeze_approved()     (immutable)
       reject            → apply_reject_or_revision()
       request_revision  → fork after approve if needed
  → GET /report?version=N  /  GET /report/versions[/{n}]
  → CaseDetail history + ApprovedReport → window.print() / PDF
```

| Kural | Davranış |
|-------|----------|
| İlk pipeline draft | version 1 (mutable) |
| Approve | `immutable: true`; `clinically_validated` false kalır |
| Reject / revision (mutable) | status + notes; gerekirse aynı sürüm |
| Revision after approve | Yeni mutable sürüm; önceki onaylı snapshot kalır |
| Concurrent review | Lock → biri 200, diğeri **409** |
| Re-analyze while approved | **409** (sessiz overwrite yok) |

PDF: sunucu tarafı PDF kütüphanesi yok; `ApprovedReport` + `@media print` + `window.print()` (E2E’de Chromium `page.pdf()` ile doğrulanır).

---

## 10. Auth, RBAC ve güvenlik

### Auth modları

| Mod | Env | Davranış |
|-----|-----|----------|
| Demo (varsayılan) | `VETMIND_AUTH_ENABLED=0` | Principal `demo`, capability `*` |
| Auth açık | `VETMIND_AUTH_ENABLED=1` | Bearer JWT ve/veya `X-API-Key` |
| Protected | `VETMIND_DEPLOYMENT_MODE=protected` | Auth zorunlu + non-default JWT secret ve veritabanı şifresi; fail-closed startup |

### RBAC (özet)

| Rol | Yetenekler (özet) |
|-----|-------------------|
| `demo` / `service` / `admin` | `*` |
| `vet` | cases write/read, analyze, dicom, documents, rag:search |
| `expert` | cases read, analyze, review, rag:search, dicom (demo) |
| `clinic_owner` | cases read, rag:search, clinic manage, dicom (okuma) |

Capability sabitleri: `backend/app/auth/rbac.py` (`cases:write`, `review`, `rag:admin`, …).

### Kullanıcı hesapları ve oturum (#31)

Tüm hesaplar backend'de tutulur: demo seed kullanıcılar, kayıt olanlar ve Admin → Kullanıcılar'dan oluşturulanlar. Tarayıcıda hesap veya şifre saklanmaz.

| Konu | Davranış |
|------|----------|
| Şifre saklama | stdlib scrypt hash (`backend/app/auth/passwords.py`). Eski düz metin kayıtlar backend açılırken otomatik hash'lenir |
| Şifre politikası | En az 8 karakter, en az bir harf ve bir rakam (kayıt, admin, sıfırlama, değiştirme) |
| Kayıt | `POST /api/v1/auth/register`. Yalnızca `vet` kayıt olabilir ve admin onayı bekler (kliniği `VETMIND_SELF_REGISTRATION_OWNER_CLINIC`). Diğer roller kayıtla açılmaz. `VETMIND_SELF_REGISTRATION=0` kapatır. E-posta kayıtlı olsa da olmasa da aynı `202` cevabı döner (#41) |
| E-posta doğrulama (#41) | Kayıttan sonra 24 saat geçerli tek kullanımlık link gider (`VETMIND_EMAIL_VERIFY_TTL_SECONDS`). Kayıtlı adrese link yerine "zaten hesabınız var" e-postası gider, şifre değişmez. `POST /auth/verify-email` doğrular, `POST /auth/verify-email/resend` yeni link yollar (aynı cevap + deneme sınırı). Doğrulanmamış hesap admin tarafından aktifleştirilemez; admin "doğrulanmış işaretle" diyebilir. Eski hesaplar, demo ve admin'in açtığı hesaplar doğrulanmış sayılır |
| Klinik kuralı | `vet` / `expert` / `clinic_owner` hesapları klinik atanmadan aktif olamaz |
| Access token | HS256 JWT, varsayılan 15 dk (`VETMIND_JWT_TTL_SECONDS`), `tv` (token_version) claim'i taşır |
| Refresh token | Opak, 7 gün kayan pencere (`VETMIND_REFRESH_TTL_SECONDS`). Her kullanımda döner. Kullanılmış token 20 sn sonra tekrar gelirse oturum ailesi iptal edilir. DB'de sadece SHA-256 |
| Çıkış | `POST /api/v1/auth/logout` refresh ailesini iptal eder |
| Şifre değiştirme | `POST /api/v1/auth/password/change` (giriş yapmış kullanıcı). Diğer oturumlar kapanır |
| İki adımlı giriş (#107) | İsteğe bağlı TOTP (Google / Microsoft Authenticator). Ayarlar → QR ile kurulum, 10 tek kullanımlık yedek kod (scrypt hash'li). Açıkken `/auth/login` token yerine 5 dk geçerli tek kullanımlık bir bilet döner; `/auth/mfa/verify` kod veya yedek kodla girişi tamamlar. Aynı kod iki kez kabul edilmez, yanlış kodlara deneme sınırı uygulanır. Gizli anahtar Fernet ile şifreli saklanır (`VETMIND_MFA_ENCRYPTION_KEY`; yoksa JWT secret'tan HKDF ile türetilir). Admin → Kullanıcılar'daki **"İki adımlı doğrulama zorunluluğu"** kartından roller zorunlu tutulur (veritabanında saklanır, Alembic `0005`; kaydedilene kadar başlangıç değeri `VETMIND_MFA_REQUIRED_ROLES`). Kurmayan kullanıcı bir sonraki girişinde yalnızca Ayarlar'da kurulum yapabileceği bir oturum alır. Aynı sayfada 2FA sütunu ve "2FA'yı sıfırla" (telefon kaybı). **Demo hesaplar (`*@demo.local`) hiçbir zaman etkilenmez**: 2FA açamaz, zorunluluk uygulanmaz |
| Şifremi unuttum | `POST /api/v1/auth/password/forgot` → 30 dk geçerli tek kullanımlık link. Hesap olsa da olmasa da aynı cevap. `VETMIND_SMTP_*` ile gerçek e-posta gider. E-posta sunucusu yoksa ekran formu göstermez, yöneticiye yönlendirir; API demo modda e-postayı sunucu log'una yazar |
| Sıfırlama | `POST /api/v1/auth/password/reset`. Tüm oturumlar kapanır |
| Deneme sınırı | login, register, forgot, reset, change için `429` + `Retry-After` (`VETMIND_AUTH_RATE_LIMIT`). Vaka AI sohbeti (`POST /api/v1/cases/{id}/ai-chat`) kullanıcı başına 10 dakikada 30 soru (`ai_chat_rate_limited`). Sayaçlar süreç belleğinde (`VETMIND_REDIS_URL` ile Redis'te); tablo dolunca önce süresi dolmuş sayaçlar silinir, canlı bir kilit yeni anahtarlarla düşürülemez |
| Canlı akış | Kullanıcı başına en fazla 8 açık SSE akışı; dokuzuncusu en eskisini `closed` olayıyla kapatır, o sekme tekrar görünür olunca yeniden bağlanır |
| Karantina | `manifest.json` atomik yazılır ve sahip e-postası / klinik içermez (dosya şifresizdir). Okunamayan manifest `503 quarantine_manifest_damaged` döner. Protected modda `VETMIND_MFA_ENCRYPTION_KEY` yoksa açılışta uyarı loglanır |
| Kalıcı silme (KVKK) | `DELETE /api/v1/cases/{id}?reason=…` yalnızca admin. Vakaya bağlı tüm yüklemeler (ana DICOM, belge, ekler, vakaya yazılmış geç PACS parçaları) karantinadan ve ingestion kayıtlarından silinir; başka vakaya onaylanmış bir ingest kalır. Rapor linkleri iptal edilir, vaka bildirimleri silinir. Audit: `case.delete` (gerekçe) ve `case.delete_files` (silinen / kalan / silinemeyen ingest id'leri) |
| Yükleme | DICOM ve belge yüklemesi ayrıştırma, tarama ve şifrelemeyi iş parçacığı havuzunda yapar; büyük bir çalışma diğer istekleri bekletmez |
| Audit ekranı (#106) | `/guvenlik`: son 24 saat / 7 gün kartları, şüpheli durumlar (15 dk içinde 5+ başarısız giriş, deneme sınırı, kullanılmış refresh token'ın tekrar gelmesi), olay / kişi / sonuç / tarih filtresi (adres çubuğunda paylaşılabilir), satır ayrıntısı, CSV (en fazla 5 000 satır, formül enjeksiyonuna karşı temizlenmiş). Admin her şeyi, klinik sahibi sadece kendi kliniğini görür. Ekran **sadece okur**: hesap kilitlemez, değiştirmez. Ekranı açmak ve CSV indirmek de audit'e yazılır (`admin.audit_view`, `admin.audit_export`). IP / tarayıcı bilgisi tutulmaz |

Ayarların tamamı ve varsayılanları: `backend/.env.example`.

### Frontend ↔ backend auth

1. Giriş / kayıt `backendLogin` / `backendRegister` ile yapılır. UI oturumu `src/shared/auth/session.ts` → localStorage (`vetmind.demo.session`)
2. Token çifti: `vetmind.backend.jwt` + `vetmind.backend.refresh` (protected modda sessionStorage). `backend.ts` `Authorization: Bearer` ekler, 401'de bir kez sessizce yenileyip isteği tekrarlar. Yenileme reddedilirse `vetmind:auth-expired` olayıyla çıkış yapılır
3. Sayfalar: `/kayit`, `/giris`, `/sifremi-unuttum`, `/sifre-sifirla?token=…`, `/eposta-dogrula?token=…` (EN: `/register`, `/login`, `/forgot-password`, `/reset-password`, `/verify-email`), Ayarlar → Şifre değiştir (sadece auth açıkken)
4. Çıkışta backend'deki refresh token iptal edilir ve IndexedDB DICOM önbelleği temizlenir

### Güvenlik notları (dürüst)

- Varsayılan auth kapalı; internete açık deploy için **uygun değil**.
- Demo seed şifresi (`demo1234`) ve varsayılan JWT secret bilinir. Protected mod varsayılan veya 32 karakterden kısa secret ile açılmaz; PostgreSQL kullanırken herkesçe bilinen `vetmind` veritabanı şifresiyle de açılmaz (`VETMIND_DB_PASSWORD` ya da kendi şifrenle `VETMIND_DATABASE_URL`).
- Auth açıkken (veya protected modda) `/docs`, `/redoc`, `/openapi.json` kapalıdır; `/api/v1/health` ayrıntıları yalnızca admin / API anahtarına gösterilir.
- nginx her yanıta CSP, `X-Frame-Options`, `nosniff`, `Referrer-Policy` ve HSTS ekler (`docker/security-headers.conf`).
- Bir admin, başka bir admin'in şifresini, sıfırlama bağlantısını veya 2FA'sını JWT ile sıfırlayamaz; bunun için API anahtarı gerekir.
- `*@demo.local` demo hesapları yalnızca demo modda vardır; protected modda giriş yapamaz (aynı veritabanında demo moddan kalmış olsalar bile). Testler için `VETMIND_DEMO_ACCOUNTS=1` ile bilinçli olarak açılabilir.
- `docker compose` web (8080) ve PostgreSQL (5432) portlarını yalnızca `127.0.0.1`'de açar: demo modda giriş yoktur ve rol seçici herkesi admin yapar. Başka makinelerden erişim için protected overlay'i kullanın (`VETMIND_WEB_BIND`).
- Deneme sayaçları varsayılan olarak süreç belleğinde (yeniden başlatmada sıfırlanır, birden fazla worker'da her biri ayrı sayar). `VETMIND_REDIS_URL` verilirse Redis'te tutulur: tüm worker'lar ortak sayar, yeniden başlatmada kaybolmaz (Redis'e ulaşılamazsa belleğe düşer; `/api/v1/health` → `rate_limit_backend`).
- Docker'da istemci IP'si nginx'in eklediği `X-Forwarded-For` halkasından okunur (`VETMIND_TRUST_PROXY_HEADERS=1`, #120); aksi hâlde tüm kullanıcılar tek IP sayılırdı.
- Kayıt, şifremi unuttum ve doğrulama linkini tekrar gönderme uçları kayıtlı e-postayı belli etmez (aynı cevap, iş cevaptan sonra yapılır).
- Quarantine yerel diskte. `VETMIND_ENCRYPTION_AT_REST=aes-gcm` + `VETMIND_BLOB_KEY` ile dosyalar AES-256-GCM şifreli yazılır (#126); eski düz dosyalar okunmaya devam eder, `python scripts/encrypt_quarantine.py` onları yerinde şifreler. Anahtar kaybolursa dosyalar açılamaz: yedekleyin. Virüs taraması ClamAV ile (`VETMIND_MALWARE_SCANNER=clamav`).
- Tenant isolation auth açık + `tenant_isolation` ile anlamlıdır.
- AI çıktıları tanı değildir; UI disclaimer'ları bilinçlidir.

---

## 11. Frontend

### Rotalar

| Rota (TR; EN karşılığı da var) | Sayfa (aksi yazmadıkça `src/features/…`) | Roller | Backend kullanımı |
|------|-------|--------|-------------------|
| `/` | `shared/shell/Landing.tsx` (misafir) / `src/app/Dashboard.tsx` | misafir / tümü | — |
| `/giris`, `/kayit` | `auth/Login.tsx`, `auth/Register.tsx` | — | `POST /auth/login`, `POST /auth/register` (yalnız veteriner, admin onayıyla) |
| `/sifremi-unuttum`, `/sifre-sifirla` | `auth/ForgotPassword.tsx`, `auth/ResetPassword.tsx` | — / tümü | `POST /auth/password/forgot`, `/reset` |
| `/eposta-dogrula` | `auth/VerifyEmail.tsx` | — / tümü | `POST /auth/verify-email`, `/verify-email/resend` |
| `/ayarlar` | `auth/Settings.tsx` | vet, expert, clinic_owner, admin | ayarlar, şifre değiştir |
| `/vakalar/yeni` | `cases/NewCase.tsx` | vet | vaka aç → tetkik yükleme (DICOM) → analiz |
| `/vakalar` | `cases/CaseList.tsx` | vet, expert, clinic_owner | liste; `?durum=onaylandi` onaylı raporlar |
| `/vakalar/:id` | `cases/CaseDetailPage.tsx` | vet, expert, clinic_owner | vaka, bulgular, geçmiş, RAG, önceki tetkikler (`patients/PriorStudiesPanel.tsx`) |
| `/vakalar/:id/isleme` | `analysis/Processing.tsx` | vet, expert | job poll |
| `/vakalar/:id/calisma` | `expert/RadiologistWorkspace.tsx` | expert | review submit (+ hydrate) |
| `/vakalar/:id/inceleme` | yönlendirme → `/calisma` | expert | eski bağlantı |
| `/kuyruk`, `/ai-tekrar` | `expert/ReviewQueue.tsx`, `expert/ExpertAiResend.tsx` | expert | kuyruk, AI'ye yeniden gönderme |
| `/raporlar/:id` | `reports/ApprovedReport.tsx` | vet, expert, clinic_owner | onaylı rapor + PDF |
| `/raporlar` | yönlendirme → `/vakalar?durum=onaylandi` | — | eski bağlantı (#81) |
| `/rapor-baglanti` | `reports/ReportLink.tsx` | herkes (bağlantıyla) | paylaşılan rapor |
| `/hastalar`, `/hastalar/:id` | `patients/PatientsPage.tsx`, `patients/PatientDetailPage.tsx` | vet, clinic_owner, expert | hasta kaydı, hastanın tetkikleri |
| `/pacs` | `pacs/PacsInbox.tsx` | vet, clinic_owner | gelen tetkikler, bağlantı durumu |
| `/ekibim` | `admin/ClinicTeam.tsx` | clinic_owner | klinik ekibi |
| `/dicom-yukle` | yönlendirme → `/vakalar/yeni` | — | eski bağlantı (#79); test build'inde eski sayfa |
| `/sorular` | `questions/QuestionsPage.tsx` | vet, expert | bütün vakalardaki sorular ve yanıtlar: menüde "Uzmana Sor" / "Veteriner Soruları" |
| `/mesajlar`, `/mesajlar/:threadId` | `messaging/Messages.tsx` | vet, expert, clinic_owner, admin | mesajlaşma |
| `/ai-dersleri` | `rag-admin/AiLessons.tsx` | expert, admin | `/lessons` |
| `/moduller` | `rag-admin/Modules.tsx` | admin | `/models/readiness`, `/models/review-summary`: sunucuda kayıtlı modeller (gerçek/mock, açık/kapalı), çalıştırma ve çelişki kararı sayıları |
| `/bilgi-tabani` | `rag-admin/KnowledgeBase.tsx` | admin | `rag/*` |
| `/kullanicilar`, `/radyologlarim` | `admin/AdminUsers.tsx`, `admin/AdminRadiologists.tsx` | admin | kullanıcı yönetimi |
| `/faturalama` | `admin/AdminBilling.tsx` | admin | fiyat listesi ve kliniklerin aylık hesap dökümü |
| `/guvenlik` | `admin/SecurityAudit.tsx` | admin, clinic_owner (kendi kliniği) | `GET /admin/audit`, `/summary`, `/export.csv` |
| `/ai-mimarisi` | `admin/AiArchitecture.tsx` | admin | çalışan AI hattının şeması |
| `/sistem`, `/model-performansi` | `admin/SystemStatus.tsx`, `admin/ModelPerformance.tsx` | admin | `GET /health`, değerlendirme sonuçları |

Rotalar her feature'ın `routes.tsx` dosyasında; `src/App.tsx` bunları bağlar. Rol kapısı: `src/shared/shell/routing.tsx` → `<Gate roles={[...]}>`.

### Önemli bileşenler / lib

| Dosya | Amaç |
|-------|------|
| `src/shared/shell/lazyPage.ts` + `src/shared/ui/PageLoader.tsx` | Sayfalar `React.lazy` ile ayrı parçalarda yüklenir. Yeni sürümden sonra eski parça bulunamazsa sayfa bir kez yenilenir |
| `vite.config.ts` (`manualChunks`) | `react-vendor`, `icons`, `charts` (sadece grafikli sayfalar), `dicom` kütüphane parçaları |
| `src/shared/dicom/DicomViewer.tsx` + `src/shared/lib/dicomPreview.ts` | Tarayıcı viewer (klinik PACS değil) |
| `src/shared/ui/RagCitations.tsx` | `rag_citations` paneli |
| `src/shared/api/*` | Domain'lere ayrılmış `/api/v1` istemcisi (`client.ts`: token, 401'de yenileme), async poll |
| `src/shared/lib/caseMapper.ts` | Backend record → UI `VetCase` |
| `src/shared/auth/session.ts` | Oturum + JWT saklama |
| `src/shared/shell/AppContext.tsx` | Backend hydrate / refresh |
| `src/shared/shell/CommandPalette.tsx` + `menu.tsx` | Her yerden arama (**Cmd+K** / **Ctrl+K** ya da üst çubuktaki **Ara**): rolün menü sayfaları; veteriner, radyolog ve klinik sahibi için ayrıca vakalar (`GET /cases?q=`) ve hastalar (`GET /patients?q=`), listelerle aynı klinik kapsamında. İlk kullanımda yüklenir; ilk yükleme bütçesine girmez |

Modül sınırları ve import kuralları: [docs/modularization.md](docs/modularization.md).

---

## 12. API referansı

Önek: `/api/v1`. Bütün uçların tam listesi koddan üretilir: http://127.0.0.1:8000/docs. Aşağıdaki tablo ana uçları açıklar.

| Method | Path | Amaç |
|--------|------|------|
| GET | `/health` | Canlılık + storage / rag / jobs / auth / vision bayrakları |
| GET | `/ready` | Hazırlık: veritabanı yanıt veriyorsa 200, vermiyorsa 503 (`{"failed": ["database"]}`); yük dengeleyici / orkestratör için |
| GET | `/auth/status` | Auth zorunlu mu, kurulum e-posta gönderebiliyor mu (`email_delivery`)? |
| POST | `/auth/login` | Access + refresh token |
| POST | `/auth/register` | Veteriner kaydı veya yeni klinik kaydı (`role: clinic_owner` + `clinic_name`; klinik numarasını sunucu üretir). İkisi de doğrulama e-postası + admin onayı ister |
| POST | `/auth/verify-email` | E-postadaki link ile adresi doğrula |
| POST | `/auth/verify-email/resend` | Yeni doğrulama linki (her adrese aynı cevap) |
| POST | `/auth/refresh` | Token çiftini yenile (rotation) |
| POST | `/auth/logout` | Refresh ailesini iptal et |
| POST | `/auth/mfa/verify` | İkinci adım: bilet + kod / yedek kod → token çifti |
| GET | `/auth/mfa/status` | 2FA durumu (açık mı, kalan yedek kod, rol zorunluluğu, demo hesap mı) |
| POST | `/auth/mfa/setup` · `/enable` · `/disable` · `/backup-codes` | Kurulum (QR), açma (yedek kodlar bir kez gösterilir), kapatma ve yeni yedek kodlar (şifre + kod) |
| PUT | `/clinic/name` | Klinik sahibi: kliniğin adı; yeni vakalara ve raporlarına yazılır, eskiler değişmez |
| GET / PUT | `/me/leave` | Radyolog: kendi izninin son günü; otomatik atama o güne kadar onu atlar |
| GET | `/admin/clinics` | Admin: hesabı olan her klinik (ad, üye sayısı, onay bekleyen yeni klinik sahibi); klinik numarası yazmak yerine seçmek için |
| GET / PUT | `/admin/billing/prices` | Admin: fiyat listesi (para birimi, modaliteye göre taban fiyat, aciliyete göre ek ücret) |
| GET | `/admin/billing/statement?clinic_id=&month=YYYY-MM[&format=csv]` | Admin: bir kliniğin aylık hesap dökümü (ay içinde ilk kez onaylanan raporlar × fiyat listesi; tahsilat yok) |
| GET | `/clinic/billing/statement?month=YYYY-MM[&format=csv]` | Klinik sahibi: kendi kliniğinin aylık hesap dökümü |
| GET | `/admin/clinics/activity` | Admin: klinik başına son 30 gün ile önceki 30 günün vaka sayısı, rapor süresi ve durumu; hasta bilgisi içermez |
| POST | `/admin/users/{email}/mfa-reset` | Admin: kullanıcının 2FA'sını kapatır, oturumlarını sonlandırır |
| GET / PUT | `/admin/mfa-policy` | 2FA zorunlu roller (kaynak: ekran / sunucu ayarı / yok) |
| POST | `/auth/password/change` | Şifre değiştir (giriş gerekli) |
| POST | `/auth/password/forgot` | Sıfırlama linki e-postala |
| POST | `/auth/password/reset` | Link ile yeni şifre |
| GET | `/auth/me` | Principal |
| GET | `/admin/audit` | Audit kayıtları (`event_type` tam ya da `auth.` gibi ön ek, `actor`, `outcome`, `clinic_id`, `since`, `until`, `limit`, `cursor`) |
| GET | `/admin/audit/summary` | Özet kartları ve şüpheli durumlar (son 7 gün) |
| GET | `/admin/audit/export.csv` | Aynı filtrelerle CSV (en fazla 5 000 satır) |
| POST | `/cases` | Sentetik vaka oluştur (opsiyonel `patient_id`) |
| GET / POST | `/patients` | Hasta ara (`?q=` ad, mikroçip, klinik no) / oluştur (#108) |
| GET / PATCH | `/patients/{id}` | Hasta kaydı |
| GET | `/patients/{id}/studies` | Hastanın tüm tetkikleri |
| POST | `/patients/{id}/merge` | Çift kaydı birleştir (klinik sahibi / admin) |
| GET | `/cases/{id}/prior-studies` | Vakanın önceki tetkikleri veya hasta önerileri |
| PUT | `/cases/{id}/patient` | Vakayı hastaya bağla / bağlantıyı kaldır |
| POST | `/cases/{id}/classification/correct` | Klinik (vet, klinik sahibi, admin) gönderilmiş görüntülü vakanın modalite/bölgesini sebebiyle düzeltir; uzman taslağa başlamadıysa (`review_started_at` boş). Eski AI bulguları ve taslak silinir, yeni analiz kuyruğa girer (202, iş). Atanmış uzmana `classification_corrected` bildirimi. 409: `classification_locked`, `analysis_in_progress`, `no_change`, yönlendirme kodları (`xr_thorax_only`, `mr_ct_no_thorax`, …) |
| PATCH | `/cases/{id}/patient-info` | Klinik (vet, klinik sahibi, admin) vakanın hasta bilgisini ve öyküsünü uzman karar verene kadar düzeltir; yalnız gönderilen alanlar değişir. Karardan sonra 409 `case_locked`, analiz başladıktan sonra tür 409 `species_locked`. Vaka geçmişine ve audit'e yalnız alan adları yazılır |
| GET / POST / PUT | `/cases/{id}/owner-summary` | Sahip özeti: durum / oluştur (onaylı rapor gerekir) / düzenle (#113) |
| POST | `/cases/{id}/owner-summary/approve` | Özeti onayla |
| POST | `/cases/{id}/report-view-links` | Onaylı raporun güncel sürümü için paylaşım bağlantısı (201: `token` bir kez, `expires_at`, `report_version`; onaylı rapor yoksa 409 `report_not_approved`). Veteriner iletir, sistem göndermez; yeni bağlantı eskisini iptal eder; `report_link.issue` audit'e yazılır. İptal: `/report-view-links/revoke`. Sahip sayfası (`POST /public/report-view`), veterinerin bu sürümden yazıp onayladığı sade notu da (`owner_note`, uyarısıyla) gösterir |
| GET | `/cases/{id}/owner-summary.pdf` | Onaylı özetin PDF'i |
| GET | `/cases` | Vaka listesi; sayfalı (`limit`, `offset`, `X-Total-Count`) ve sunucuda süzülür: `status` / `exclude_status` (tekrarlanabilir), `overdue`, `modality`, `species`, `priority`, `assigned_to` (e-posta ya da `unassigned`), `submitted_by`, `q` (#343) |
| GET | `/cases/counts` | Liste kartları: tüm görünür vakalar üzerinden sayaçlar ve atanmış uzmanlar (SQL'de sayılır) |
| GET | `/cases/worklist` | Radyolog iş listesi; sayfalı (`limit`, `offset`, `X-Total-Count`): `status` (tekrarlanabilir), `modality`, `priority` (tekrarlanabilir), `assigned_to`, `q`, `sla=true` (gecikmiş ya da 12 saat içinde dolacak), `model_conflict=true` (son analizde modelleri çelişen vakalar; radyolog ve yönetici, diğer roller 403), `sort=worklist` (öncelik, en son gelen önce) / `worklist_due` (öncelik, en az süre kalan önce) (#368) |
| GET | `/cases/worklist/counts` | İş listesi sekme sayaçları: `all` / `urgent` / `sla` / `mine` / `model_conflicts` arama, modalite ve `model_conflict` süzgecine uyar; `model_conflicts` yetkisiz rolde `null`; `by_modality`, `by_region` bütün kuyruk (SQL'de sayılır, #368) |
| GET | `/cases/trend` | Panellerin 7 günlük grafiği: gün başına oluşturulan vakalar ve bugünkü durumları (`created`, `approved`, `in_review`); `days` 1-31, `utc_offset_minutes` izleyicinin takvimi için (#368) |
| GET | `/cases/team` | Klinik ekibinin iş yükü: radyolog ve gönderen veteriner başına toplam, açık, geciken, 12 saat içinde dolacak ve onaylı vaka sayıları; her kişinin ilk `per_person` (0-20, varsayılan 4) vakası ve atanmamış açık vakalar. İptal edilen taslaklar sayılmaz (#368) |
| GET | `/cases/overview` | Veteriner paneli: aşamalar (hazırlanıyor, radyologda, rapor hazır, paylaşıldı), yoldaki raporlar (`on_the_way`, süresi en az kalan önce), tür dağılımı, son `weeks` (1-26, varsayılan 8) haftada gönderilen vakalar (izleyenin takviminde, pazartesiden), en yeni `recent_limit` vaka ve veterineri bekleyen işler (başarısız analiz, okunmamış mesaj, iletilmemiş onaylı rapor, taslak; tür başına sayı, ilk `todo_limit` vaka). Hepsi sunucuda, kliniğin tüm görünen vakaları üzerinden; iptal edilen taslaklar sayılmaz (#368) |
| GET | `/cases/export.csv` | Liste filtreleriyle eşleşen bütün vakalar CSV olarak (klinik kapsamlı, formül enjeksiyonuna karşı temizlenmiş, `lang=tr|en`, akışla); audit: `cases.exported` |
| GET | `/cases/usual-report-time` | Benzer öncelikteki raporların son 90 gündeki süresi (`?priority=`); 5 rapordan azsa `null` |
| GET | `/cases/{id}` | Tam vaka kaydı |
| GET | `/models/regression/latest` | Uzman kararları üzerinde eski / yeni model sürümü karşılaştırmasının son sonucu (yönetici; yoksa 204) |
| GET | `/models/phantom-benchmark/latest` | Görüntü modellerinin çizilmiş fantomlardaki karşılaştırmasının son sonucu; modellerin metinleri olmadan sayılar (yönetici; yoksa 204) |
| GET | `/models/reading-rules/latest` | Okuma kurallarının sentetik cümle setindeki son karnesi ve bir öncekiyle karşılaştırma; konu ve grup başına sayılar, hatalı okumalar (yönetici; yoksa 204) |
| POST | `/cases/{id}/model-input` | ImagingModelInput üret / yenile |
| GET | `/cases/{id}/model-input` | Model input getir |
| GET | `/cases/{id}/findings` | Structured findings |
| POST | `/cases/{id}/analyze` | Sync pipeline |
| POST | `/cases/{id}/analyze/async` | Async enqueue (202) |
| GET | `/jobs/{id}` | Job durumu / outcome |
| GET | `/jobs/{id}/time-left` | Süren analizin tahmini kalan süresi (aralık; ölçüm yoksa `unknown`); bekleyen analizde `queued` ve önündeki bekleyen sayısı (`ahead`) |
| POST | `/jobs/{id}/cancel` | Cooperative iptal |
| GET | `/cases/{id}/report` | Draft / sürüm (`?version=`) |
| GET | `/cases/{id}/report/versions` | Sürüm listesi |
| GET | `/cases/{id}/report/versions/{n}` | Belirli sürüm |
| POST | `/cases/{id}/cancel` | Klinik vakayı sebebiyle iptal eder (kayıt saklanır): taslak, başarısız analiz ya da uzmanın henüz taslağa başlamadığı gönderilmiş vaka (`review_started_at` boş; geri çekme). Atanmış uzmana `case_withdrawn` bildirimi gider. Uzman başladıysa 409 `case_not_cancellable` |
| DELETE | `/cases/{id}/report/deliver` | Yanlışlıkla basılan "Sahibiyle paylaşıldı" işaretini bir gün içinde kaldırır (rapor metni değişmez); sonra 409 `delivery_undo_expired` |
| POST | `/cases/{id}/report/final-look` | Onaydan önce metin kontrolü: sonuç–bulgu ve hasta kaydı çelişkileri (uzman; hiçbir şeyi kaydetmez) |
| POST | `/cases/{id}/review` | Uzman inceleme. Onayda son bakış notlarının her biri `acknowledged_notes` içinde işaretlenmeli, yoksa 409 `final_look_unacknowledged`; açık ciddi uyarılar `acknowledged_warnings` ile kaydedilir. Taslağın dayandığı analizde (son tamamlanmış analiz; süren, iptal edilen ya da başarısız olan yeniden analiz sayılmaz) modellerin çeliştiği ve kimsenin karar vermediği her satır (`model-runs` → `conflict_rows`, karar: `model-decisions` `kind=conflict`) ya karar almalı ya da anahtarı `acknowledged_model_conflicts` içinde olmalı, yoksa 409 `model_conflicts_unresolved` |
| GET | `/questions` | Veteriner ile radyolog arasındaki sorular, kişiyi ilgilendiren bütün vakalardan (vet, expert; klinik kapsamında). Bitmiş olanlardan en yeni 50 vaka |
| GET | `/questions/count` | Menüdeki sayı: yanıt bekleyen sorular ve görülmemiş yanıtlar |
| POST | `/care/cases/{id}/critical/withdraw` | Uzman acil işaretini gerekçeyle geri çeker; gönderen hekime bildirilir, onaylı rapor metni değişmez |
| POST | `/care/cases/{id}/follow-up/dismiss`, `…/reopen` | Kontrol önerisini kapat / `POST /care/cases/{id}/follow-up/reopen` ile yeniden aç (gönderen klinik; radyoloğun tarihi değişmez) |
| GET | `/cases/{id}/marks` | Görüntüleyicide saklanan ölçümler ve oklar (mesafe, açı, VHS, kord, ok; kesit ve değeriyle) ve anahtar görüntüler (`key`). Radyologlar için; veteriner 403 (#347) |
| POST | `/cases/{id}/marks` | Bitmiş bir ölçümü sakla; yazarı oturumdaki kullanıcı. Kesit vakanın kendi görüntüsü olmalı, değilse 422 `mark_unknown_slice`. Rapor onaylıysa 409 `marks_locked`; vakada en çok 300 |
| DELETE | `/cases/{id}/marks/{mark_id}` | Ölçümü sil; yalnızca çizen okuyucu (`mark_not_yours`), onaydan sonra 409 |
| GET | `/cases/{id}/lesion-masks` | MR/BT serisinde voksel voksel boyanmış lezyonlar: kesit başına maske, voksel sayısı, `volume_mm3` ve merkezin hasta koordinatı. Hacim DICOM ölçülerinden hesaplanır; hesaplanamazsa `null` ve nedeni (`volume_problem`). Radyologlar için, veteriner 403. Ayrıntı: `docs/VOKSEL_LEZYON.md` |
| POST | `/cases/{id}/lesion-masks` | Yeni lezyon; bütün kesitler vakanın aynı MR/CT serisinden olmalı (422 `mask_several_series`, `mask_needs_mr_or_ct`, `mask_wrong_size`). Rapor onaylıysa 409 `marks_locked` |
| PUT | `/cases/{id}/lesion-masks/{mask_id}` | Lezyonu düzelt; yalnızca boyayan. `revision` eskiyse 409 `mask_changed` |
| DELETE | `/cases/{id}/lesion-masks/{mask_id}` | Lezyonu sil; yalnızca boyayan, onaydan sonra 409 |
| PUT | `/care/cases/{id}/outcome` | Klinik: ameliyat, patoloji ya da seyir ne gösterdi; onaylayan radyoloğa bildirilir, rapor değişmez |
| POST | `/dicom/upload` | Multipart DICOM → quarantine |
| POST | `/dicom/demo/{kind}` | `brain_mri` \| `cervical_mri` \| `brain_ct` \| `thorax_xr` |
| GET | `/dicom/fixtures/{kind}/{index}` | Viewer için `.dcm` |
| GET | `/dicom/ingestions/{id}` | Ingestion kaydı |
| POST | `/dicom/ingestions/{id}/confirm` | Sınıflandırma onayı → case |
| POST | `/documents/upload` | PDF/JPG/PNG/text |
| GET | `/documents/ingestions/{id}` | Doküman ingestion |
| POST | `/documents/ingestions/{id}/confirm` | Onay → case |
| GET | `/ai-modules` | AI'ın taslak yazdığı tetkikler (`limited`, `modules`); ekranlar göndermeden önce bunu söyler |
| GET | `/rag/search?q=&top_k=` | RAG arama |
| POST | `/rag/reindex` | İndeks yenile (admin) |
| POST | `/rag/documents` | Özel pasaj ekle (admin) |

Backend özeti: [backend/README.md](backend/README.md).

---

## 13. Ortam değişkenleri

Şablon: [`backend/.env.example`](backend/.env.example) · okuma: `backend/app/settings.py`.

### Temel

| Değişken | Varsayılan | Anlam |
|----------|------------|--------|
| `VETMIND_STORAGE` | `postgres` | `postgres` \| `sqlite` (yerel geliştirme) \| `memory` (testler) |
| `VETMIND_DATABASE_URL` / `DATABASE_URL` | `postgresql://vetmind:vetmind@localhost:5432/vetmind` | Postgres DSN |
| `VETMIND_SQLITE_PATH` | `./data/vetmind.sqlite3` | `VETMIND_STORAGE=sqlite` iken tek dosya |
| `VETMIND_QUARANTINE_ROOT` | `./data/quarantine` | Karantina kökü |
| `VETMIND_ASYNC_DELAY_MS` | `400` | Async yapay gecikme (0–10000) |
| `VETMIND_DEMO_SEED` | `0` | `1` → vaka yokken örnek vakaları yükle (§5 Örnek vakalar) |

### Jobs

| Değişken | Varsayılan | Anlam |
|----------|------------|--------|
| `VETMIND_JOB_BACKEND` | `thread` | `thread` \| `rq` |
| `VETMIND_REDIS_URL` | — | RQ Redis URL |
| `VETMIND_RQ_QUEUE` | `vetmind` | Kuyruk adı (API ve worker aynı değeri kullanır; `vetmind-gpu` → `rq_gpu_worker`) |

### RAG / Vision / LLM

| Değişken | Varsayılan | Anlam |
|----------|------------|--------|
| `VETMIND_AI_MODULES` | `feline-brain-mr` | AI'ın okuduğu tetkikler, virgülle; diğerleri taslaksız uzmana gider. `all` sınırı kaldırır (yalnızca değerlendirme ve test). Bilinmeyen ad açılışı durdurur |
| `VETMIND_RAG` | `embedding` | `embedding` \| `lexical` |
| `VETMIND_RAG_EMBEDDING` | `ollama` | `ollama` (bge-m3, anlamsal; ulaşılamazsa hash) \| `hash` |
| `VETMIND_RAG_EMBEDDING_MODEL` / `_URL` | `bge-m3` / `http://localhost:11434` | Embedding modeli ve Ollama adresi |
| `VETMIND_RAG_STORE` | `auto` | `auto` (PostgreSQL varsa `pgvector`, yoksa `json`) \| `pgvector` \| `json` \| `chroma` (isteğe bağlı, `requirements-chroma.txt`) |
| `VETMIND_CHROMA_PATH` | `./data/chroma` | Yalnızca `RAG_STORE=chroma`: Chroma klasörü |
| `VETMIND_CHROMA_URL` | — | Yalnızca `RAG_STORE=chroma`: ayrı Chroma sunucusu (ör. `http://chroma:8000`) |
| `VETMIND_RAG_INDEX_PATH` | `./data/rag_index.json` | JSON indeks: `RAG_STORE=json` deposu veya pgvector / Chroma'ya ilk taşıma kaynağı |
| `VETMIND_VISION_ENDPOINT` | — | Remote Vision HTTP |
| `VETMIND_VISION_MODEL_ID` | `remote-vision-v1` | Remote model id |
| `VETMIND_VISION_API_KEY` | — | Bearer |
| `VETMIND_VISION_MODALITIES` / `_REGIONS` | — | Endpoint set ise zorunlu capability beyanı |
| `VETMIND_VISION_EXECUTION_POLICY` | `exclusive_real` | `exclusive_real` \| `mixed` |
| `VETMIND_LLM_PROVIDER` | `mock` | `mock` \| `stub` \| `http` \| `ollama` \| `openai` \| `anthropic` (+ `vllm`, `openrouter`, `groq`, `lmstudio`) |
| `VETMIND_LLM_MODEL_ID` | — | Model adı, ör. `qwen2.5:7b` (`anthropic` boşsa varsayılan model) |
| `VETMIND_TRUSTED_MODEL_ORIGINS` | — | Virgülle ayrılmış `şema://host:port` listesi (ör. `http://10.0.0.5:11434`). Bu bilgisayar dışındaki bir model sunucusu yalnızca burada yazıyorsa kullanılır. Ollama ise yine modelin yerel olduğu doğrulanır; Ollama değilse (vLLM) operatörün sözüne güvenilir |
| `VETMIND_LOCAL_MODELS_ONLY` | `0` | `1`: dış model servisleri (Gemini, OpenAI, Anthropic, özel HTTP servisleri) kapanır; yalnızca doğrulanmış yerel ve güvenilir sunucular kalır. Gerçek vaka verisinde önerilir |
| `VETMIND_OLLAMA_REQUIRE_NO_CLOUD` | görüntü için zorunlu | `all`: Ollama bulut özelliklerinin kapalı olması şartı metin modellerine de uygulanır. Görüntü (VLM) için her zaman şarttır; gevşetilemez |
| `VETMIND_LLM_CONTEXT_TOKENS` | Ollama: `4096`, diğerleri: kontrol yok | Modelin bağlam penceresi. Prompt + çıktı sığmayacaksa veya sunucu prompt'u kestiyse (`usage.prompt_tokens` çok düşük) uyarı loglanır. Ollama'da `OLLAMA_CONTEXT_LENGTH` ile aynı yapın |
| `VETMIND_LLM_ENDPOINT` | sağlayıcıya göre | Temel URL (Ollama: `http://localhost:11434/v1`) |
| `VETMIND_LLM_API_KEY` | — | OpenAI / Anthropic için |
| `VETMIND_LLM_TIMEOUT_S` | `30` | Gerçek modelde **180** önerilir |
| `VETMIND_LLM_PROMPT_VERSION` | `vetmind-report-v5` | `v2` metin · `v3` tek çağrı + tanılar · `v4` iki adım + onarım · `v5` v4 + atıf örneği |
| `VETMIND_LLM_VERIFY` | `false` | Hakem (atıf doğrulama) çağrısı |
| `VETMIND_LLM_AUTO_REVISE` | `true` | Kontroller sorun bulursa bir otomatik düzeltme çağrısı (yalnız sorun varsa) |
| `VETMIND_LLM_AUTO_REVISE_TIMEOUT_S` | `45` | Düzeltme çağrısı için süre sınırı; aşılırsa ilk taslak kalır |
| `VETMIND_LLM_VERIFIER_MODEL_ID` | yazar model | Farklı hakem modeli (aynı sunucu) |
| `VETMIND_LLM_REPORT_LANGUAGE` | `tr` | `tr` \| `en` |
| `VETMIND_LLM_TEMPERATURE` / `_MAX_TOKENS` / `_JSON_MODE` | `0.2` / `2048` / `schema` | Bkz. [docs/LLM_KATMANI.md](docs/LLM_KATMANI.md) |
| `VETMIND_CLASSIFIER_LLM` | `0` | `1` → DICOM sınıflandırıcıda boşlukları dil modeli doldurur (§4.4) |
| `VETMIND_CLASSIFIER_LLM_MODEL_ID` | `VETMIND_LLM_MODEL_ID` | Sınıflandırıcı için ayrı model |
| `VETMIND_RAG_CARD_LLM` | `0` | `1` → yüklenen bilgi bankası kaynaklarının bölge/tür etiketinde kuralların boş bıraktığını dil modeli doldurur |
| `VETMIND_CLASSIFIER_LLM_TIMEOUT_S` | `20` | Aşılırsa o yükleme için kurallarla devam edilir |

### Auth / güvenlik

| Değişken | Varsayılan | Anlam |
|----------|------------|--------|
| `VETMIND_AUTH_ENABLED` | `0` | `1` → JWT/API key zorunlu |
| `VETMIND_API_KEY` | — | `X-API-Key` |
| `VETMIND_JWT_SECRET` | demo secret | Auth açıkken değiştirin |
| `VETMIND_JWT_TTL_SECONDS` | `900` | Access token süresi (15 dk); refresh token ile yenilenir |
| `VETMIND_DEPLOYMENT_MODE` | `demo` | `demo` \| `protected` |
| `VETMIND_TENANT_ISOLATION` | auth açıkken veya protected modda: on, aksi halde off | Klinik izolasyonu |
| `VETMIND_ALLOW_INSECURE_DEMO` | off | Auth kapalıyken anonim isteklere tam yetki (yalnızca yerel geliştirme); protected modda ve varsayılan JWT secret ile auth açıkken kabul edilmez |
| `VETMIND_DEMO_ACCOUNTS` | demo: on, protected: off | `*@demo.local` hesapları (`demo1234`) giriş yapabilir mi; protected'da yalnızca test için |
| `VETMIND_MALWARE_SCANNER` | — | `clamav` = her DICOM/belge yüklemesi ClamAV daemon'ında taranır (virüs → 422, tarayıcıya ulaşılamazsa → 503). Protected modda zorunlu; `fake_clean` yalnızca testte |
| `VETMIND_CLAMD_HOST` / `VETMIND_CLAMD_PORT` / `VETMIND_CLAMD_SOCKET` | `127.0.0.1` / `3310` / — | ClamAV daemon adresi (TCP ya da Unix soketi) |
| `VETMIND_ALLOW_TEST_SCANNER` | off | Protected modda her dosyayı temiz sayan test tarayıcısına izin (yalnızca CI / readiness, gerçek veri yok) |
| `VETMIND_CORS_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Tarayıcıdan API'yi çağırabilecek adresler (virgülle). Docker/nginx aynı adresten sunduğu için gerekmez; frontend ayrı domaindeyse onu yazın. Protected modda `*` kabul edilmez |
| `VETMIND_TRUST_PROXY_HEADERS` | `0` (Docker compose: `1`) | İstemci IP'si için `X-Forwarded-For`'un son halkası (nginx'in eklediği). Yalnızca güvenilir proxy arkasında açın; kapalıyken nginx arkasındaki tüm kullanıcılar tek IP sayılır |
| `VETMIND_TRUSTED_PROXY` | – (kapalı) | Yalnız Docker web kapsayıcısı: önündeki TLS vekilinin adresi; `gateway` (aynı makine) ya da bir IPv4 adresi. Giriş sınırları o zaman gerçek ziyaretçi adresine göre işler ([runbook](docs/OPERASYON_RUNBOOK.md) §0) |
| `VETMIND_AUDIT_LOG_PATH` | `./data/audit/security.jsonl` | Audit JSONL |
| `VETMIND_ENCRYPTION_AT_REST` / `VETMIND_BLOB_KEY` | `none` / — | `aes-gcm` → karantina dosyaları AES-256-GCM ile şifreli (anahtar: 32 bayt, url-safe base64; üretmek için `python -c "import base64,os;print(base64.urlsafe_b64encode(os.urandom(32)).decode())"`). Geçersiz anahtarla uygulama açılmaz |
| `VETMIND_DICOM_MAX_FILES` / `VETMIND_DICOM_MAX_FILE_MB` / `VETMIND_DICOM_MAX_TOTAL_MB` | `1000` / `64` / `512` | Bir DICOM yüklemesinin sınırları (#125). Büyütürseniz nginx `client_max_body_size` ve `src/shared/lib/dicomFolder.ts` sabitlerini de eşitleyin; dosyalar karantinaya yazılana kadar bellekte tutulur |
| `VETMIND_MAX_CONCURRENT_ANALYZE` | `2` | Aynı anda çalışan analiz sayısı; fazlası sırada bekler. Yerel modeller tek ekran kartını paylaşır: büyük sayı analizleri hızlandırmaz, birbirini bekletir (ölçüm: `ml/remote/README.md`) |

---

## 14. Opsiyonel altyapı

### Redis (RQ işleri)

```bash
docker compose up -d db                              # repo kökünden: PostgreSQL
cd backend
docker compose -f docker-compose.yml up -d           # Redis
pip install -r requirements-optional.txt
export VETMIND_JOB_BACKEND=rq
export VETMIND_REDIS_URL=redis://127.0.0.1:6379/0
# terminal A
uvicorn app.main:app --reload --port 8000
# terminal B
python -m app.workers.rq_worker
```

### Mock remote Vision

```bash
cd backend
python scripts/mock_vision_server.py   # :8090/infer
export VETMIND_VISION_ENDPOINT=http://127.0.0.1:8090/infer
# + modality/region capability env’leri (settings / .env.example)
```

### Geçici (test) storage

```bash
export VETMIND_STORAGE=memory
```

---

## 15. Testler

### Envanter (Phase 6 baseline)

| Katman | Konum | Not |
|--------|-------|-----|
| Frontend unit | `src/**/*.test.ts` | Vitest |
| Backend | `backend/tests/` | ~1100 pytest (güncel sayı: `cd backend && pytest --collect-only -q \| tail -1`) |
| Phase 6 API journeys | `test_phase6_e2e_journey.py` | DICOM→approve→versions, authz, persistence, … |
| Browser E2E | `e2e/*.spec.ts` | Tam workflow + negatives + smoke |
| Typecheck / build | `npm run typecheck` · `npm run build` | |

### Komutlar

```bash
npm test
npm run typecheck
npm run lint                                         # ESLint (eslint.config.js); hata = CI kırmızı, uyarı serbest
npm run build
npm run backend:test
# veya: cd backend && pytest
cd backend && ruff check .                           # Python lint (backend/ruff.toml); güvenli düzeltmeler: ruff check --fix .
# Windows'ta Vitest'i büyük harfli sürücü yolundan çalıştırın (C:\...); küçük c:\ ile tüm testler "suite bulunamadı" der

npm run e2e                                          # demo modu (masaüstü + mobil), Windows/macOS/Linux
E2E_PROTECTED=1 npx playwright test --project=e2e-protected   # korumalı mod (auth açık)
# Sistem Google Chrome kullanılır (channel: chrome); tarayıcı indirmez.

# PostgreSQL testleri (CI'da ayrı iş; boş bir test veritabanı verin, tabloları siler):
VETMIND_TEST_DATABASE_URL=postgresql://vetmind:vetmind@localhost:5432/vetmind_test \
  pytest -m postgres tests/test_sql_stores.py tests/test_postgres_app.py -q
```

### Browser E2E kapsamı

| Dosya | Senaryo |
|-------|---------|
| `e2e/full-workflow.spec.ts` | Login → Brain MRI demo → viewer/slice → confirm+analyze → findings → expert approve → versions → print/PDF |
| `e2e/negative.spec.ts` | Geçersiz DICOM, yetkisiz inceleme, refresh kalıcılık, timeout, cancel, backend down |
| `e2e/demo-journey.spec.ts` | Login / logout (desktop + mobil viewport) |

Playwright izole sqlite kullanır (`e2e/.data/`); üretim `backend/data/` dokunulmaz. Backend'i
`scripts/e2e-backend.mjs` başlatır (her işletim sisteminde; her çalıştırmada veri sıfırlanır, gerçek
LLM çağrılmaz). 8000 ya da 5173 doluysa (örneğin `npm run dev` açıkken) testler kendiliğinden boş portlara
geçer (`scripts/e2e-ports.mjs`), sitenin derlenmiş halini kullanır ve açık sunuculara dokunmaz. CI'da (`.github/workflows/ci.yml` → **E2E** işi) her push ve PR'da çalışır; demo
testleri 3 paralel makineye bölünür (`--shard`, her makinenin kendi backend'i ve veritabanı vardır),
korumalı mod birinci makinede çalışır. Hata olursa Playwright raporu ve trace'ler makine başına
`playwright-report-1`, `-2`, `-3` artifact'i olarak indirilebilir.
Trace açmak için: `npx playwright show-trace <trace.zip>`.
Kendi sunucularınla (`E2E_NO_WEBSERVER=1`) `npm run verify` çalıştırırken korumalı testler ayrı, auth açık bir çift ister: `E2E_PROTECTED=1 E2E_BACKEND_PORT=8011 node scripts/e2e-backend.mjs` ve ona yönlenen bir Vite; adresleri `E2E_PROTECTED_BASE_URL` ve `E2E_PROTECTED_API_URL` ile ver. Verilmezse bu adım başarısız olur, auth kapalı sunucuda klinik ayrımını test etmez. Demo ve korumalı backend `e2e/.data` altında ayrı klasör kullanır, aynı anda çalışabilir.

### Backend test odakları (örnek)

`test_api`, `test_dicom`, `test_ct_xr`, `test_documents`, `test_quarantine`, `test_orchestrator`, `test_router`, `test_mock_vision`, `test_http_vision`, `test_llm`, `test_rag` / `test_embedding_rag`, `test_async_analyze`, `test_report_versioning`, `test_auth` / `test_rbac`, `test_phase3_ai_readiness`, `test_phase5_security`, `test_phase6_e2e_journey`, `test_hardening_p0`, …

---

## 16. Depo düzeni

| Klasör | İçerik | Ayrıntı |
|--------|--------|---------|
| `src/` | React arayüzü: `features/` (ekranlar), `shared/` (ortak), `app/` (birleştirme) | [docs/modularization.md](docs/modularization.md) |
| `backend/app/` | FastAPI uygulaması; birleştirme noktası `container.py` | [docs/ARCHITECTURE_MAP.md](docs/ARCHITECTURE_MAP.md) |
| `backend/migrations/`, `backend/tests/`, `backend/eval/` | Alembic şema geçişleri, testler, değerlendirme setleri | [backend/README.md](backend/README.md) |
| `e2e/` | Playwright testleri; rota ve rol haritası `e2e/app-map.json` | §15 |
| `evaluation/`, `ml/`, `benchmarks/` | Çevrimdışı ölçüm ve eğitim; uygulama yalnızca eğitim verisi dışa aktarırken `ml/evaluation/patient_split.py` dosyasını kullanır | [docs/ARCHITECTURE_MAP.md](docs/ARCHITECTURE_MAP.md) |
| `scripts/quality/`, `.claude/` | Değişiklik kontrolleri ve geliştirme ajanlarının kuralları | [docs/engineering/SYSTEM.md](docs/engineering/SYSTEM.md) |
| `docs/` | Belgeler; `docs/arsiv/` yalnızca tarihçe | [docs/README.md](docs/README.md) |

---

## 17. Swap-in noktaları

Gerçek modeller / altyapı eklerken orchestrator’ı yeniden yazmak gerekmez:

| Katman | Dosyalar |
|--------|----------|
| Vision | `models/mock_vision.py`, `models/http_vision.py`, `models/interfaces.py` |
| LLM | `llm/mock_provider.py`, `llm/http_provider.py`, `llm/interfaces.py`, `llm/factory.py` |
| RAG | `rag/embedding_retriever.py`, `rag/vector_store.py` |
| Repo | `services/repository.py`, `services/sqlite_repository.py` (`SqlCaseRepository`), `storage/sql.py` |
| Jobs | `workers/job_backend.py` |
| Wiring | `container.py` (yalnızca bağlama) |
| Capabilities | `routing/capabilities.py`, `routing/remote_config.py` |

| Katman | Varsayılan (demo) | Gerçek şekilli | Klinik üretim |
|--------|-------------------|----------------|---------------|
| Vision | Mock fixture | HTTP remote adapter | Validate edilmiş GPU model + pixel pipeline |
| LLM | Mock | HTTP provider | Vendor LLM + privacy + audit |
| RAG | Hash / lexical seed | Aynı yüzey | Gerçek embed + vector DB |
| Jobs | Thread | RQ + Redis | Managed queue / K8s |
| Auth | Kapalı | JWT + API key | OAuth/SSO IdP |

---

## 18. Dokümantasyon indeksi

Tam liste ve hangi belgenin güncel olduğu: [docs/README.md](docs/README.md).

| Belge | Amaç |
|-------|------|
| [ARCHITECTURE.md](ARCHITECTURE.md) | Mimari, API, kalıcılık, frontend, güvenlik, demo |
| [docs/README.md](docs/README.md) | `docs/` dizini: güncel belgeler ve arşiv |
| [docs/modularization.md](docs/modularization.md) | Frontend/backend modül sınırları (`src/features`, `src/shared`) |
| [docs/ARCHITECTURE_MAP.md](docs/ARCHITECTURE_MAP.md) | Paket → API → FE mimari haritası |
| [docs/ARCHITECTURE_AND_LLM.md](docs/ARCHITECTURE_AND_LLM.md) | AI/LLM pipeline, mock↔real, eksikler |
| [docs/LLM_KATMANI.md](docs/LLM_KATMANI.md) | **LLM katmanı:** sağlayıcılar, prompt sürümleri, doğrulama/hakem, KVKK, değerlendirme, geri bildirim |
| [docs/ACIK_KAYNAK_ARASTIRMA.md](docs/ACIK_KAYNAK_ARASTIRMA.md) | Açık kaynak modeller, doğrulayıcılar, değerlendirme araçları, veri setleri — araştırma |
| [docs/MASTER_ROADMAP.md](docs/MASTER_ROADMAP.md) | Master engineering roadmap — workstream'ler, kabul kriterleri |
| [docs/ENGINEERING_STATUS.md](docs/ENGINEERING_STATUS.md) | Olgunluk skorları ve quality-gate listesi |
| [docs/TECHNICAL_DEBT.md](docs/TECHNICAL_DEBT.md) | Öncelikli teknik borç kaydı |
| [docs/RELEASE_READINESS.md](docs/RELEASE_READINESS.md) | Demo / protected / Goal A / Goal B GO–NO-GO |
| [docs/READINESS_GOALS.md](docs/READINESS_GOALS.md) | Goal A vs Goal B ayrımı (karıştırma) |
| [docs/PROTECTED_DEMO_RUNBOOK.md](docs/PROTECTED_DEMO_RUNBOOK.md) | Auth-on / protected demo runbook |
| [docs/TRAINING_EXPORT_RUNBOOK.md](docs/TRAINING_EXPORT_RUNBOOK.md) | Verify → training export runbook |
| [docs/MODEL_PROMOTION.md](docs/MODEL_PROMOTION.md) | Deneysel checkpoint promotion kuralları |
| [docs/INTEGRATION_PLAYBOOK.md](docs/INTEGRATION_PLAYBOOK.md) | AI/LLM/veri gelince bağlama (basit Türkçe) |
| [docs/HEDEF_MIMARI_GAP_ISSUE_LISTESI.md](docs/HEDEF_MIMARI_GAP_ISSUE_LISTESI.md) | Hedef mimari gap / issue listesi |
| [docs/arsiv/](docs/arsiv/) | Tarihsel faz raporları (PHASE_*), Ekim denetimleri, uygulanmamış planlar |
| [backend/eval/](backend/eval/) | Değerlendirme setleri; [results/README.md](backend/eval/results/README.md) hangi sonucun nerede kullanıldığını yazar |
| [backend/README.md](backend/README.md) | Backend env + API kısa özet |
| [backend/.env.example](backend/.env.example) | Ortam şablonu |

Davranış çelişkisi varsa kaynak kod esas alınır (`container.py`, `orchestrator.py`, API router’lar).

---

## 19. Uyarılar ve sonraki adımlar

**Kullanım uyarısı:** Bitirme prototipidir. Klinik karar, tanı veya tedavi önerisi olarak kullanılamaz. Korumalı klinik veri için auth, izolasyon, şifreleme, AV ve model validasyonu tamamlanmadan deploy edilmemelidir.

**LLM katmanı — yapılabilecekler** (bkz. [araştırma](docs/ACIK_KAYNAK_ARASTIRMA.md)):

| # | İş | Neden | Kim |
|---|----|-------|-----|
| 1 | **Referans raporlu test seti** — VRM uzmanlarının yazdığı gerçek (anonim) vakalar + referans rapor. Veri biçimi ve anonimleştirme kontrolü (`scripts/check_deid.py`): [VRM_TEST_SETI.md](docs/VRM_TEST_SETI.md) (#130) | GREEN tarzı klinik hata sayımı ve klinik doğruluk ölçümü için şart | Buğra + VRM |
| 2 | ~~GREEN tarzı referanslı değerlendirme~~ → `scripts/reference_eval.py` hazır: uydurma / atlanan bulgu, yanlış konum, yanlış ciddiyet; sonuç Model Performansı sayfasında (#130) | Atıf kontrolünün ötesinde gerçek kalite ölçümü | — |
| 3 | **Hakem doğruluğunu ölçmek** — ölçüm kodu hazır (`reference_eval.py --mode given`: kappa, GREEN farkı); uzman notları gerekiyor. İlk küçük ölçümde iki yerel hakem aynı taslaklarda uyuşmadı, tek GREEN puanı başarı ölçüsü değildir ([ayrıntı](docs/VRM_TEST_SETI.md#4-çalıştırma)). TurkMedNLI alt kümesiyle hakem model seçimi açık | Hakeme ne kadar güvenebileceğimizi bilmek | Alperen |
| 4 | **Türkçe veteriner terim sözlüğü** — İngilizce terimlerin (%3–9) Türkçe karşılıkları | Rapor dili tutarlılığı | Alperen + Buğra |
| 5 | **Uzman düzeltmeleriyle ince ayar (LoRA)** — `feedback/export?format=chat` hazır | Yeterli onaylı rapor biriktikçe model alana uyum sağlar | Alperen |
| 6 | **Sunucuda model** — vLLM + guidance/XGrammar ile yapılandırılmış çıktı; daha büyük model (Qwen 14B+) | Hız (dizüstünde ~1 dk/rapor) ve kalite | Beyza + Alperen |
| 7 | **Görüntü tarafı için MedGemma 4B** — açık, çok modlu tıbbi model (göğüs röntgeni rapor üretiminde güçlü) | Gerçek Vision bulguları | Beyza |
| 8 | ~~Ollama bağlam penceresi~~ → sığmayan / kesilen prompt artık loglanıyor, kurulum §4.4'te (#129) | Prompt sessizce kesilmesin | — |

**Olası sonraki adımlar (platform):**

1. Gerçek şirket Vision / GPU serving (HTTP adapter üzerinde)  
2. ~~Anlamsal embedding + vektör veritabanı~~ → bge-m3 + pgvector (#101, #117; ChromaDB isteğe bağlı, #103)  
3. OAuth / SSO IdP  
4. Object storage quarantine  
5. K8s / managed queue  
6. Daha zengin ilişkisel klinik şema (JSONB’den çıkış)  
7. Klinik validasyon ve regülasyon süreci (bu deponun dışında)  

---

*Son güncelleme: 2026-12-22 · Backend `0.3.0` · tek PostgreSQL veritabanı (#102) + pgvector (#117) · hasta kaydı ve önceki tetkikler (#108) · iki adımlı giriş (#107) · güvenlik / audit ekranı (#106) · sahip için sade özet (#113) · ClamAV tarama ve güvenlik başlıkları · yeniden başlatmada yarım analizlerin kapanması (#118) · veteriner paneli "Sizi bekleyenler" · react-router 7 / Vite 8 / Vitest 5*
