# VetMind AI — Engineering Status

**Last verified commit:** `e85dab3` (+ Phase 0–1 WIP on working tree)  
**Last status update:** 2026-12-16 (end-of-day report below; the scores are from 2026-11-09)  
**Readiness frame:** [READINESS_GOALS.md](READINESS_GOALS.md) Goal A (pre-training software) — **not** Goal B clinical-use.

## Living maturity scores (software 0–10)

Scores reflect verified code + tests + integration. Clinical diagnostic accuracy is **out of scope** for a 10.

| WS | Workstream | Score | Gate status | Evidence anchors |
|----|------------|------:|-------------|------------------|
| 1 | Clinical Workflow | 7.0 | Partial | `e2e/full-workflow.spec.ts`, `test_phase6_e2e_journey.py` |
| 2 | Frontend UX | 7.2 | Partial | Vitest; Register demo honesty; ProvenanceBanner on workspace |
| 3 | DICOM / Imaging | 7.5 | Strong | `test_dicom*.py`, `test_quarantine.py`, `DicomViewer.tsx` |
| 4 | AI Orchestration | 6.5 | Partial | `orchestration/orchestrator.py`, RAG relevance tests |
| 5 | Data Engineering | 7.0 | Partial | export + finding_code + FE export panel + runbook |
| 6 | Annotation | 7.5 | Strong | evidence API + `e2e/annotation-overlays.spec.ts` |
| 7 | Model Training | 5.0 | Partial | CPU-safe tiny loop + experiment manifest (torch optional) |
| 8 | Evaluation | 7.2 | Strong | harness + train-output fail-closed gate |
| 9 | Model Registry | 6.2 | Partial | readiness + promotion doc (no auto Gemini promote) |
| 10 | Security / Privacy | 6.0 | Partial | auth default off; Tier A/B protected-demo runbook + Login banners |
| 11 | DevOps / CI | 5.5 | Partial | `.github/workflows/ci.yml` + `run_regression_gate.sh` |
| 12 | Docs / Observability | 7.5 | Strong | Master docs suite linked from README |

**Initiative average (unweighted):** ~6.8 / 10 software readiness (Goal A software; not clinical).

## Quality-gate checklist (use before marking a WS complete)

- [ ] Implementation exists in tree  
- [ ] Targeted tests pass  
- [ ] Integration path verified (API and/or E2E)  
- [ ] Security implications reviewed  
- [ ] Master docs updated  
- [ ] Existing workflows still functional  
- [ ] Known limitations documented  

## Active initiative phases

| Phase | Status | Notes |
|-------|--------|-------|
| 0 Master docs | Done | Five master docs + README index |
| 1 CI + honesty | Done | Actions CI; Register honesty; provenance banner; mock deploy labels |
| 2 Export ops | Done | Runbook + Model Performance export UI + deliver UX |
| 3 Train contract | Done | CPU tiny train + manifest + promotion doc |
| 4 Protected demo | Done | Runbook Tier A/B + Login mode banners |

## Gün sonu raporu: 2026-12-16

Starter Kit oturumunun sonucu. Aynı gün `main`'e başka çalışmaların PR'ları da girdi (#330, #340-#371); onlar bu rapora dahil değildir.
Durum işaretleri: **[main]** birleşti · **[#376]** klinik paketi, birleşti · **[son paket]** `feat/case-outcome` dalı, bu rapor da onunla gelir · **[deneysel]** etkin değil.

### Yeni ürün özellikleri
- **Uzman:** onaydan sonra sıradaki vaka tek tıkla açılır, hastanın eski raporu yerinde okunur, mesafe ölçümü rapora yazılır **[main]**. Onaydan önce metindeki taraf, seviye, boyut, tür ve cinsiyet çelişkileri gösterilir; kliniğin sorusu da aynı pencerededir **[#376]**. Rapor kontrol çekimi öneriyor ama hatırlatma seçilmemişse tek tuşla eklenir; uzman kendi iznini girer **[son paket]**.
- **Klinik:** kontrol tarihi takvime eklenir, kapatılan öneri yeniden açılır, sessiz kalan PACS bağlantısı uyarı verir **[main]**. Benzer raporların genelde ne kadar sürdüğü görünür **[#376]**. Vakanın sonucu (ameliyat, patoloji, seyir) yazılır ve raporu onaylayan uzmana bildirilir **[son paket]**.

### Ticari ve yönetim
- Klinik adı yeni rapor ve PDF'lerde yer alır; yeni klinik ilk adımlarını görür; yönetici, vaka göndermeyi azaltan klinikleri görür; klinik sahibi uzman iznini girer **[#376]**.
- Vaka sonucu kaydı, uzmanların gerçek sonuçtan öğrenmesi için bir farklılaşma adımıdır **[son paket]**.

### Düzeltilen hatalar
- **[main]** Kesit okları ölçüme nokta ekliyordu; ölçüm çizgisi başka kesitte görünüyordu; görüntü türü süzgecinde adlar eksikti; bilgi tabanı araması en uygun kaynağı nadiren atlıyordu; yarım mesaj başka sayfaya bakınca siliniyordu; telefonda konuşmadan vakaya gidilemiyordu; CI, yeni torch sürümüyle bozuluyordu.
- **[#376]** İki metinde sayı süslü parantezle görünüyordu.
- **[son paket]** PACS ayar kartında yazılar kenara yapışıktı.

### Arayüz
- Tarayıcının gri onay kutusu yerine ne olacağını söyleyen kendi penceremiz; okunmamış bildirim sayısı sekmede **[son paket]**.

### Starter Kit
- Kuruldu (#372, sürüm 0.3.0, `cd9e2cf`) ve altı aşaması sınırlarıyla açıldı (#374) **[main]**. Özgün kit deposuna dokunulmadı.
- **Gerçekten kullanılan:** ürün keşfi ve sıralama, sınırlı otonom çalışma, çalışma korumaları, kalıcı hafıza, beceri önerisi yazma, bağımsız denetim.
- **Açık ama kullanılmayan:** on ajanlı karşılaştırma (`experiment.mjs`), beceri denemesi ve etkinleştirme, `hard-question`, `weigh-options`, `optimize`, `plan-work`, hafıza dışa/içe aktarma.
- **Otonom çalışmalar:** iki kez başladı. İlki üst üste üç yanlış ipucunu eleyip kendini durdurdu, bir şey üretmedi. İkincisi 9 dakikada 3 iş bitirdi, 1 fikri yanlış olduğu için geri çevirdi (test dışında 62 satır) ve #377 ile birleşti. Diğer özellikler kit kurallarıyla ama normal geliştirmeyle yapıldı.

### Geliştirme süreci
- **Değişiklik günlüğü çakışması:** son 60 birleştirmedeki 7 çakışmanın 5'inde bu dosya vardı. `merge=union` kuralı bu beşinde elle yapılan sonucun aynısını verdi. Yalnızca yerel git'te ölçüldü; GitHub'ın kuralı uygulayıp uygulamadığı bilinmiyor **[son paket]**.
- **Testte ad tahmini:** o gün yaklaşık sekiz yeni test, tahmin edilen bir ad yüzünden ilk denemede kaldı. Adlar önce koddan okununca sonraki iki test ilk denemede geçti. Örnek küçük; kanıt değil, umut verici.
- **Birbirini geçersiz kılan dallar:** #377 birleşince #376'nın bitmiş denetimi geçersiz oldu ve yaklaşık 9 dakikalık tam denetim yinelendi. Bu yüzden kalan işler tek pakette toplandı.
- Toplam zaman kazancı ölçülmedi; "şu kadar hızlandık" denemez.

### Öğrenilenler ve beceri önerileri
- Yerel hafızadaki başlıca dersler: tam denetim sürerken ikinci test çalıştırma (`8d4c5f09`); çeviri anahtarı silmeden önce çalışırken kurulan adlara bak (`b693f0ff`); testten önce adları koddan oku (`1f197401`); ortak dosyaya dokunan dalları denetimden önce birleştir (`96a5d081`). Elenen yanlış ipuçları da gerekçesiyle kayıtlı.
- **[deneysel]** `283f7edd`: "testte kullanılan her adı koddan al" öneri olarak yazıldı. Hiçbir yerde yüklü değil, karşılaştırması yapılmadı.

### Sınırlar ve açık işler
- Eski koda dönülürse izin tarihi olan hesaplar ve sonucu yazılmış vakalar önce temizlenmeli: eski kayıt biçimi yeni alanları tanımaz.
- İzin günü sunucuda UTC'ye göre hesaplanır, gece yarısı birkaç saat kayabilir. Olağan rapor süresi en yeni 200 onaylı vakaya bakar.
- Sahibin kararını bekleyen: on ajanlı karşılaştırma, `finish-batch` sadeleştirmesi. Sıradaki aday: ölçümlerin vakayla saklanması (#347).

## Do not claim

- Clinical production readiness  
- Certified de-identification  
- Validated veterinary model performance  
- Goal A as Goal B  

## Related

- [MASTER_ROADMAP.md](MASTER_ROADMAP.md)  
- [ARCHITECTURE_MAP.md](ARCHITECTURE_MAP.md)  
- [TECHNICAL_DEBT.md](TECHNICAL_DEBT.md)  
- [RELEASE_READINESS.md](RELEASE_READINESS.md)  
