# VetMind AI: Proje Analizi

**Tarih:** 2026-12-22 · **İncelenen sürüm:** `main` a9d29e38 (v0.3.0 sonrası)
**Yöntem:** kod, belgeler, açık issue ve PR'lar, güvenlik / tip / lint taramaları. Canlı sistemde ya da gerçek hasta verisiyle deneme yapılmadı.

## 1. Kısa sonuç

- **Yazılım sağlam.** Vaka gönderme, yapay zekâ taslağı, uzman onayı ve değişmez rapor akışı çalışıyor. `main` üzerinde CI yeşil, bilinen paket açığı yok.
- **Klinik kullanıma hazır değil.** En büyük engel kod değil, ölçüm: yapay zekânın gerçek hayvan vakalarında ne kadar doğru okuduğu bilinmiyor.
- **En değerli sonraki adım:** uzman raporlu 20–30 anonim referans vaka. Açık yapay zekâ işlerinin çoğu bunu bekliyor (#130).

| Kullanım | Durum |
|---|---|
| Sentetik veriyle demo / sunum | Hazır |
| Hesaplı, korumalı demo | Hazır; kurulumda §5'teki ayarlar açılmalı |
| Gerçek klinikte kullanım | **Hazır değil** (§7, "Kurum ya da veri bekleyenler") |

## 2. Proje ne yapıyor

Veteriner klinikleri ile uzman radyologlar arasında teleradyoloji köprüsü. Yapay zekâ taslak hazırlar, **raporu yalnızca uzman onaylar**.

1. Veteriner DICOM ya da belge yükler. Dosya karantinaya alınır; hasta bilgileri dosyadan doldurulur.
2. Tür, modalite ve bölge önerilir, veteriner onaylar.
3. Görüntü modeli kesitleri okur ve bulgu listesi çıkarır. Hangi kesite bakıldığı kayıtlıdır.
4. Dil modeli, bulgulara `[F#]` ve kaynaklara `[S#]` atıf yaparak Türkçe taslak yazar.
5. Kurallar taslağı denetler: taraf, omur düzeyi, ölçü, tür, cinsiyet, kaynaksız cümle, uydurma uyarı.
6. Uzman düzeltir ve onaylar. Onaylı sürüm değişmez; düzeltme yeni sürümdür.
7. Veteriner raporu sahibiyle paylaşır; kontrol ve vaka sonucu takip edilir.

**Roller:** veteriner, radyolog, klinik sahibi, yönetici. Hayvan sahibinin hesabı yoktur, yalnızca paylaşılan bağlantıyı açar.

## 3. Teknik yapı

| Katman | Teknoloji | Büyüklük |
|---|---|---|
| Arayüz | React 19, TypeScript, Vite 8, Tailwind | 427 dosya, yaklaşık 57 bin satır, 14 özellik modülü |
| Sunucu | FastAPI, tek uygulama içinde modüller (`backend/app/container.py`) | 344 dosya, yaklaşık 70 bin satır, 219 uç nokta |
| Veri | PostgreSQL + pgvector; yerelde SQLite | 18 migration |
| Yapay zekâ | Gemini, Ollama, OpenAI uyumlu ya da Anthropic; varsayılan sahte (mock) model | bge-m3 ile kaynak araması |
| Test | pytest, Vitest, Playwright | yaklaşık 2000 sunucu test fonksiyonu, 176 arayüz test dosyası, 46 tarayıcı test dosyası |

Ayrıntı: [ARCHITECTURE.md](../ARCHITECTURE.md), [AI_MIMARISI.md](AI_MIMARISI.md), [modularization.md](modularization.md).

### Güçlü yanlar
- Modül sınırları otomatik denetleniyor, istisna listesi boş (`scripts/quality/architecture-baseline.json`).
- Vaka verisi her sorguda klinik kapsamından geçiyor (`backend/app/auth/tenancy.py`).
- Taslaktaki her iddianın bulguya ya da kaynağa bağlanması isteniyor; bağlanmayan uzmana gösteriliyor.
- Onayda çelişki uyarıları tek tek kabul edilmeden rapor onaylanamıyor; bunu sunucu denetliyor.

### Zayıf yanlar
- Bazı dosyalar büyük ve sık onarım görüyor: `RadiologistWorkspace.tsx` (1378 satır), `vlm_vision.py` (1041), `api/auth.py` (978), `settings.py` (930), `NewCase.tsx` (843 satır, geçmişinde 23 onarım).
- İlk açılış boyutu sınıra dayanmıştı (159,1 KB, sınır 160 KB). Kullanılmayan üç metin bölümü ilk yüklemeden çıkarılınca 149,9 KB oldu.
- Belgeler koddan geri kalabiliyor (§4).

## 4. Bulunan sorunlar ve yapılanlar

| # | Sorun | Etkisi | Durum |
|---|---|---|---|
| 1 | Yapay zekâ, hiçbir DICOM kontrolünün vermediği bir "Güvenlik uyarısı" satırını taslağa yazabiliyor; sistem yalnızca uyarıyordu (#484) | Uzman olmayan bir uyarıyı gerçek sanabilir | Kod ve testler yazıldı: `fix/484-invented-safety-removed`. Satır çıkarılır, çıkarılan metin uzmana gösterilir |
| 2 | v0.3.0 yayımlandı ama kod hâlâ `0.2.0` diyordu. Bekleyen sürüm PR'ı, etiketten sonra eklenen iki yeniliği de 0.3.0'a yazacaktı (#487) | Sürüm geçmişi yanlış olurdu | Bu dalda düzeltildi |
| 3 | Belgeler "şifreleme ve virüs taraması yok", "CI açık iş" diyordu; oysa üçü de var | Yanlış karar, yanlış sunum | Bu dalda düzeltildi (`RELEASE_READINESS`, `TECHNICAL_DEBT`, gap listesi) |
| 4 | İngilizce arayüzde uzmanın gördüğü taslak uyarıları Türkçe kalıyor (`src/shared/lib/grounding.ts`) | İngilizce çalışan uzman güvenlik uyarısını okuyamaz | Yazıldı (#493) |
| 5 | Kesitler arasında zıt okuma varsa taslak tek tarafı yazabiliyor (#485) | Belirsiz konu kesin görünebilir | Yazıldı; birleşmesi için uzman onayı bekleniyor, §6 |
| 6 | Denetçi kararı, çok sayıda çalışma kopyası varken kaydedilmeyebiliyor (#486) | Geliştirme yavaşlar; ürünü etkilemez | Yapılacak, §7 madde 6 |
| 7 | #481 hazır ama tam denetim ve bağımsız inceleme yapılmamış | Veterinere yararlı dört iyileştirme bekliyor | Yapılacak, §7 madde 2 |

### Tarama sonuçları (2026-12-22)

| Tarama | Sonuç |
|---|---|
| `npm audit` | 0 açık |
| `pip-audit` (`requirements.txt`) | Bilinen açık yok |
| `bandit`, CI ile aynı ayar | Temiz |
| `ruff` | Temiz |
| `mypy` | Yeni hata yok; 4 eski hata listede, hepsi `api/auth.py` |
| `eslint` | 0 hata, 7 uyarı (React hook bağımlılıkları). Yedisine tek tek bakıldı, kullanıcıya yansıyan bir hata görülmedi |

## 5. Güvenlik

**Var olanlar:** sunucu hesapları, kısa ömürlü oturum, iki adımlı giriş, rol ve klinik ayrımı, denetim kaydı, deneme sınırı, ClamAV taraması, AES-256-GCM dosya şifreleme, şifreli yedek betiği.

**Gerçek ya da korumalı kurulumda dikkat:**

| Ayar | Varsayılan | Ne yapılmalı |
|---|---|---|
| `VETMIND_AUTH_ENABLED` | Kapalı (demo) | Açılmalı. Kapalıyken adrese ulaşan herkes yönetici gibi davranabilir |
| `VETMIND_DEPLOYMENT_MODE` | `demo` | `protected` |
| `VETMIND_ENCRYPTION_AT_REST` | `none` | `aes-gcm`. Hazır `docker-compose.protected` dosyası açar; başka türlü kurulan korumalı mod bunu **zorunlu tutmuyor** |
| `VETMIND_MALWARE_SCANNER` | Kapalı | `clamav`; korumalı mod onsuz açılmaz |
| `VETMIND_MFA_ENCRYPTION_KEY` | Yok | İlk kullanıcıdan önce ayrı bir anahtar verilmeli |

**Eksikler:** anahtar yönetim servisi (KMS), kurum girişi (SSO), sertifikalı anonimleştirme, `main` dalında GitHub koruması. DICOM dosyaları tek sunucunun diskinde durur; sunucu kaybında son yedeğe dönülür.

## 6. Uzman kararı bekleyen ifade (#485)

Kesitler çelişince cümleyi modelin değil kodun yazması isteniyor. Issue, ifadenin klinik gözle kontrol edilmesini şart koşuyor. Kod yazıldı, onay gelmeden birleştirilmez. Yazdığı cümle:

> Lateral ventrikül simetrisi kesitler arasında tutarsız okunmuştur: bazı kesitlerde asimetrik [F1, F4], bazı kesitlerde simetrik [F2, F3]; uzman radyolog değerlendirmesi gerekir.

Uzmana sorulacaklar:
1. Bu cümle klinik olarak uygun mu?
2. Tek tarafı yazan cümle taslaktan çıkarılsın mı? Şimdiki davranış: her bölümde çelişki başına en çok bir cümle çıkarılır ve yerine yukarıdaki cümle geçer; çıkarılan cümle uyarılarda gösterilir. Bunun için cümlenin kısa bir listedeki kelimelerle yalnızca bu okumayı söylemesi, noktayla bitmesi ve ardından bir şey gelmemesi ya da sonraki cümlenin başka bir yapının adıyla başlaması gerekir. Bu koşullara uymayan cümle tek taraflı da olsa taslakta kalır ve sabit cümle aynı bölüme ayrıca yazılır. Örneğin "Asimetri izleniyor. Görünüm kitle basısına bağlı olabilir." olduğu gibi kalır. Model farklılığı kendisi anlattıysa o cümle bulgular bölümünde uyarı göstermeden yerini sabit cümleye bırakabilir. İngilizce taslakta ve radyoloğun istediği revizyonda hiçbir cümle çıkarılmaz.
3. Sabit cümle yalnızca her iki tarafta da en az bir açık ve sade yazılmış bulgu varsa çıkıyor ve yalnızca bu bulguları gösteriyor; çekinceli yazılmış olanlar cümlede sayılmaz. Bir tarafta hiç açık bulgu yoksa taslak değişmez, tek taraflı kalabilir ve yalnızca uyarı görünür. Radyoloğun istediği revizyonda cümle iki durumda eklenmez: notunda bu konu tanınırsa (tanıma bir kelime listesine dayanır, alışılmadık bir not kaçabilir) ya da sabit cümleyi önceki taslaktan sildiyse. Modeller arasındaki farklar için vakada verdiği karar bu cümleyi etkilemez. Cümleyi bırakıp yanına kendi kararını yazdıysa ve notunda bundan söz etmediyse, sabit cümle revizyonda yeniden eklenebilir. Sistem onun yazdığını silmez, ama revizyonda taslağı model baştan yazar ve radyoloğun satırını düşürebilir (bugün de böyle); önceki sürüm geçmişte durur. Bu sınır uygun mu?
4. Ayırıcı tanılar bölümüne dokunulmuyor; orada tek okumaya dayanan bir tanı kalabilir. Bu kabul edilebilir mi?
5. Cümle yazıldığında bulgularda ve dolu bir izlenimde birlikte yer alıyor. Model farklılığı kendi cümlesiyle anlattıysa aynı bilgi aynı bölümde iki kez geçebiliyor. Bu tekrar kabul edilebilir mi?
6. Görüntü modeli bir bulguyu "belirsiz" diye işaretleyip nedenini ayrı bir nota yazabiliyor. Bu işaret çoğu bulguda bulunduğu için cümleyi engellemiyor ve cümlede görünmüyor; yalnızca "değerlendirilmedi" işaretli bulgular sayılmıyor. Belirsiz işaretli bulgular da sayılmasın mı?
7. Bir bulgu yalnızca bir tarafın genişlediğini söylüyorsa ("sağ lateral ventrikül genişlemiş") sabit cümlede taraf yazılmıyor, yalnızca "genişlemiş" yazıyor. Taraf da yazılsın mı?

## 7. Yapılması gerekenler

### Şimdi yapılabilecekler (sırayla)

| Sıra | İş | Bitti sayılması için |
|---|---|---|
| 1 | Uydurma güvenlik uyarısını taslaktan çıkar (#484) | **Yazıldı (#493).** Tam denetim, bağımsız inceleme, yeşil CI, birleşme |
| 2 | #481'i bitir: vakanın sırada mı başlanmış mı olduğu, geciken raporda "uzmana sor", hazır e-posta adresi, takip vakası | Güncel `main` ile denetim ve inceleme, birleşme |
| 3 | Uzmanın gördüğü taslak uyarılarını İngilizceye çevir | **Yazıldı (#493).** Kontrol uyarıları seçilen dilde. Sunucunun kendi sistem notları hâlâ Türkçe |
| 4 | Korumalı modda dosya şifreleme kapalıysa açık bir uyarı ver | **Yazıldı (#481 ile).** Uyarı günlükte ve Sistem Durumu sayfasında görünür |
| 5 | `api/auth.py` içindeki 4 eski tip hatasını gider | `mypy` listesi boş. Giriş kodu olduğu için ayrı PR |
| 6 | Denetçi kararının kaydedilmemesini düzelt (#486) | 30 çalışma kopyasıyla karar süre içinde kaydedilir. Kapı değişikliğidir, ayrı PR |
| 7 | İlk açılış boyutunda yer aç (`npm run check:bundle`) | **Yazıldı (#481 ile).** 10 KB boşluk; ekranlar aynı |
| 8 | `NewCase.tsx` ve `RadiologistWorkspace.tsx` dosyalarını, bir sonraki özellikte dokunulan parçadan başlayarak böl | Davranış aynı, mevcut testler geçer |

### Kişi kararı bekleyenler

| İş | Kim |
|---|---|
| #485 ifadesi ve davranışı (§6) | Uzman radyolog |
| Yeni tasarım ("Dr. Tasarım") herkes için mi olsun, kaldırılsın mı | Proje sahibi |
| Veritabanındaki "deneme" ve "Pax" hasta kayıtları birleşecek mi | Proje sahibi |
| `main` dalı için GitHub koruması | Depo yöneticisi |
| Birleşmemiş eski dallar: kurucu lisansı, PACS gelen kutusu, terim sözlüğü, iş listesi sadeleştirme | Proje sahibi. İçerikleri görülmeden silinmemeli |

### Kurum ya da veri bekleyenler

| İş | Neyi bekliyor |
|---|---|
| Klinik doğruluğu ölç (#130, #183), hata kaynağı paylarını gerçek vakalarda gör (#459) | 20–30 anonim, uzman raporlu vaka. Biçim: [VRM_TEST_SETI.md](VRM_TEST_SETI.md) |
| Görüntü okuma modelini karşılaştırıp seç (#460) | Aynı vakalar ve GPU iş istasyonu |
| Kaynak araması eşiklerini ayarla (#461) | Aynı vakalar |
| Omurga modelini hayvan verisiyle eğit (#462) | Etiketli hayvan omurga MR'ları ve GPU iş istasyonu |
| KMS, SSO, sertifikalı anonimleştirme, klinik doğrulama protokolü | Kurum kararı ve bütçe |

## 8. Bu analizin sınırları

- Klinik doğruluk hakkında bir şey söylemez; onu yalnızca referans vakalar gösterir.
- Yük testi, sızma testi ve gerçek cihazla PACS denemesi yapılmadı.
- Tarihli bir fotoğraftır. Güncel iş durumu [AUTONOMOUS_PROGRESS.md](../AUTONOMOUS_PROGRESS.md) ve GitHub issue'larındadır.
