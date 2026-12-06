# Yeni Vaka: hasta ve DICOM seçim güvenliği

Bu çalışma 5 Aralık 2026 incelemesindeki **1, 4, 8 ve 10** numaralı iş başlıklarını kapsar.
Bunlar görüşmedeki çalışma numaralarıdır; GitHub issue numarası değildir.
Başlangıç sürümü: `8a269c9092f00335f95fc76318822de5f9d2c811`.

## 1 — Ortak sahip adı farklı hayvanları birleştirmemeli

### Önceki davranış

`YILMAZ^FINDIK` ile `YILMAZ^PAMUK` içinde ortak `YILMAZ` kelimesi bulunması,
aynı hayvan olarak değerlendirilmelerine yetiyordu. Hasta kontrolü görüntülerdeki
farklı hayvanı kaçırabiliyordu. Bu kontrol bir arayüz uyarısıdır; backend'in farklı
StudyInstanceUID kontrolünü geçtiğine dair bir iddia değildir.

### Yeni davranış

- Projenin desteklediği `Owner^Animal` biçimi karşılaştırmadan önce düzleştirilmez.
- Ortak sahip adı tek başına eşleşme sağlamaz.
- Türkçe harf, büyük/küçük harf ve boşluk farklılıkları korunmuş normalizasyonla ele alınır.
- `Fındık` ile `YILMAZ^FINDIK` uyumludur; `Yılmaz` ile `YILMAZ^FINDIK` değildir.
- Yapılandırılmış iki adın hayvan bileşenleri tam olarak örtüşmelidir.
- Düz adlarda eksik soyadı tolere edilir; yalnızca bir ortak kelime bulmak yeterli değildir.
- Kısa bir adın iki farklı tam adı dolaylı olarak birleştirmesi engellenir.
- Birden fazla hasta sonucu dosyaların geliş sırasına bağlı değildir.
- Anonim veya boş hasta etiketleri eskisi gibi uyarı üretmez.

### Sınırlar

Ad karşılaştırması kimlik kanıtı değildir. Aynı adı taşıyan iki farklı hayvanı güvenilir
biçimde ayırmak için kayıt kimliği gerekir. `^` DICOM PN bileşen ayıracıdır; tüm
üreticilerin isim bileşenleri aynı veterinerlik sözleşmesini izleyeceği varsayılmamalıdır.
Kontrol bilgilendirici kalır ve yüklemeyi otomatik engellemez. Tür karışıklığına ilişkin
ayrı 2. madde bu pakete dahil değildir. Kontrolün 96 dosyalık önizlemeye dayanması da
bu pakette değiştirilmez; 5–6'nın konusu olarak kalır.

Kod: `src/shared/lib/dicomPatientCheck.ts`.

## 4 — Aynı adlı dosyalar için doğru kaldırma ve seri eşleştirmesi

### Önceki davranış

`T1/IM000001.dcm` ve `T2/IM000001.dcm` aynı dosya değildir. Dosya adına göre kurulan
Map son dosyayı, ilk ada göre arama ise ilk dosyayı seçiyordu. Seri satırından
kaldırılan dosya kullanıcının hedeflediği dosya olmayabiliyordu.

### Yeni davranış

1. DICOM çözümlenirken her önizleme gerçek kaynak `File` nesnesiyle ilişkilendirilir.
2. İlişki WeakMap içinde tutulur. Rapor JSON'una veya kalıcı önizleme verisine dosya
   nesnesi eklenmez; artık kullanılmayan önizlemeler çöp toplayıcı tarafından bırakılabilir.
3. Başarısız/yalnızca metadata içeren önizlemeler de kaynak ilişkisini korur.
4. Yerel seri satırı öncelikle bu doğrudan ilişkiyi kullanır.
5. Backend metadata'sı geldiğinde seri + SOP kimliği üzerinden kaynak aranır.
6. Kaynak ilişkisi olmayan eski önizlemelerde tam klasör yolu, ardından yalnızca
   tek aday varsa dosya adı kullanılabilir.
7. Birden fazla aday varsa ilk veya son dosya tahmin edilmez.
8. Kesin eşleşmeyen dosyalar klasör yollarıyla ayrı listelenir. Kullanıcı gerektiğinde
   doğrudan bu listedeki dosyayı kaldırabilir.
9. Çok kareli dosyanın farklı kareleri aynı dosyaya bağlanır; satır anahtarları farklıdır.
10. Kaynak indeksi bir defa oluşturulur. Her seri satırı için tüm görüntüleri yeniden
    tarayarak büyük tetkiklerde gereksiz iş yapılmaz.

### Önemli ayrım

Bu çalışma arayüzdeki dosya ilişkisini düzeltir. Backend karantina dosyalarının
adlandırılmasını ve daha önce kapatılan #204'ün sunucu çözümünü değiştirmez.
Görüntü listesiyle eşleştirme yapılamaması dosyanın bozuk olduğu anlamına gelmez.

Kod: `dicomSourceFile.ts`, `dicomPreview.ts`, `seriesFileResolver.ts`, `SeriesExplorer.tsx`.

## 8 — Hiçbir dosya kabul edilmese de ret nedeni görünmeli

### Önceki davranış

Sonuç kartı yalnızca kabul edilen dosya varsa gösteriliyordu. Tek bir geçersiz dosya
seçildiğinde ret nedeni hesaplanıyor fakat kullanıcıya gösterilmiyordu.

### Yeni davranış

- Seçim sonucu, kabul edilen dosya sayısı sıfır olduğunda da gösterilir.
- Hiç yeni dosya eklenmedi ve dosya reddedildi ise açıklamalar otomatik açılır.
- Kullanıcı açıklamaları kapatabilir. Yeni bir reddedilmiş seçim geldiğinde yeni
  sonuç tekrar açıklanır; önceki kartın kapalı olması yeni açıklamayı gizlemez.
- Kısmen başarılı seçimlerde ayrıntılar açılıp kapatılabilir.
- Önceden kabul edilmiş dosyalar korunur; yeni ret bu dosyaları silmez.
- Sıfır baytlık dosya genel format filtresinde kaybolmadan `empty` nedeni alır.
- Gizli işletim sistemi yan dosyaları için gereksiz uyarı üretilmez.
- Sonuç `role=status` ile bildirilir; ayrıntı düğmesi `aria-expanded` ve
  `aria-controls` kullanır.

Kod: `DicomIntake.tsx`, `dicomFolder.ts`.

## 10 — Form değiştiğinde eski hasta kimliğiyle sessizce gönderim yapılmamalı

### Önceki davranış

Kayıtlı Fındık seçilip formdaki ad Pamuk yapılabiliyordu. Gönderim yine Fındık'ın
hasta kimliğini kullanıyordu. Seçili kart ve bağlantıyı kaldır düğmesi vardı; eksik
olan form ile kayıt arasındaki çelişkinin çözülmesini istemekti.

### Yeni davranış

İsim veya tür, seçili hasta kaydıyla çelişirse tüm sihirbaz adımlarında bir açıklama
görünür. Hem ilerleme/gönderme düğmesinde hem gerçek gönderim fonksiyonunda koruma vardır.
Kullanıcı şu üç açık seçenekten birini kullanır:

| Seçenek | Form | Kayıtlı hasta | Vakanın bağlantısı |
| --- | --- | --- | --- |
| Kayıtlı bilgilere dön | Ad ve tür kayıtlı değerlerine döner | Değişmez | Mevcut kayda devam eder |
| Farklı hasta olarak devam et | Düzenlenmiş bilgiler korunur | Değişmez | Eski bağlantı kaldırılır; normal yeni hasta akışı kullanılır |
| Kayıtlı hastayı güncelle | Düzenlenmiş bilgiler korunur | Açık kullanıcı eylemiyle ad ve tür güncellenir | Aynı hasta kimliği korunur |

Kayıt güncellemesi yalnızca bu vakayı değil, klinik hasta kaydını değiştirir; arayüz
bunu düğmenin üzerinde açıklar. Kullanıcı yazı yazarken otomatik PATCH gönderilmez.
Mikroçip, klinik hasta numarası, ırk ve diğer alanlar bu kimlik düzeltmesinde ezilmez.

### Hata ve eşzamanlılık davranışı

- Güncelleme başarısızsa eski kayıt korunur, çelişki devam eder ve yeniden deneme sunulur.
- Bekleyen işlem sırasında çift tıklama ikinci güncelleme başlatmaz.
- Başka hasta seçilmişse önceki hastanın geç gelen cevabı yeni seçimi değiştirmez.
- Beklerken form değişmişse bu yeni bilgi ezilmez; gerekirse yeniden çelişki gösterilir.
- Bileşen kapatıldıktan sonraki cevap aktif formu değiştirmez.
- Örnek vaka ile form doldurulurken önceki gerçek hasta bağlantısı kaldırılır.
- Sadece harf büyüklüğü, Türkçe aksan veya gereksiz boşluk farkı yeni kayıt gerektirmez.
- Kayıtlı hasta için tam ad karşılaştırılır; DICOM'daki esnek ad kısaltmaları burada kullanılmaz.

Bu koruma Yeni Vaka arayüzü içindir. API'nin genel hasta eşleştirme sözleşmesini,
veritabanı şemasını veya tarihsel vakaları topluca değiştirmez.

Kod: `patientIdentity.ts`, `usePatientLink.ts`, `PatientLinkNotice.tsx`, `NewCase.tsx`.

## 5–6: Neden 96? Artırılabilir mi?

Bu pakette değiştirilmemiştir. `MAX_VIEWER_FRAMES = 96` DICOM standardının sınırı değildir.
Git geçmişinde `9f6f073` commit'i, 23 Ekim 2026 tarihli gelişmiş görüntüleyici çalışmasında
48 sınırını 96'ya yükseltir. Önceki yorum açıkça performanstan söz eder. 96'nın deneysel
olarak en iyi değer seçildiğini gösteren bir benchmark bu incelemede bulunmamıştır.

Yeni Vaka ve karşılaştırma yollarında sabit gerçekte başlangıçta seçilen/indirilen
**dosyaları** sınırlar. Çok kareli bir dosya birden fazla görüntü oluşturabilir; bu
nedenle 96 dosya her zaman 96 kare veya sabit bir bellek bütçesi demek değildir.

Önizleme pikselleri Float32Array olarak tutulur. Tek kareli 512 × 512 bir görüntünün
sadece piksel dizisi yaklaşık 1 MiB, 96 tanesi yaklaşık 96 MiB'dir. 1024 × 1024 için
aynı hesap yaklaşık 384 MiB eder. Dosya tamponları, canvas ve küçük resimler buna dahil değildir.

Sayı artırılabilir, fakat 96 yerine 200 yazmak yalnızca kesilme noktasını taşır. Daha
sağlam sonraki iş: seri metadata'sını tam listelemek, seçilen görüntüyü gerektiğinde
çözmek, devamını parça parça yüklemek ve bellekte tutulacak görüntü sayısını sınırlamaktır.

## 7: Klasör sürükleme ne demek?

“Klasör seç” düğmesi ile klasörü fareyle bırakmak aynı kodu çalıştırmıyor. Birincisinde
tarayıcı klasördeki dosyaları listeleyebiliyor. Yeni Vaka'nın bırakma işleyicisi ise
klasörün içine girmek için gereken dizin girdilerini okumuyor. Bu nedenle düğmeyle
çalışan klasör, sürükleyince boş gelebiliyor. Mevcut `collectFilesFromDataTransfer`
yardımcısını bu ekrana bağlamak sonraki çözüm olabilir; bu pakette yapılmamıştır.
(6 Aralık'ta yapıldı; aşağıdaki "Sonraki paket" bölümüne bakın.)

## Doğrulama

Frontend CI komutları:

```sh
npm ci
npm run typecheck
npm run lint
npm test
npm run build
npm run check:bundle
```

Odaklı tarayıcı senaryoları (backend/.venv ve sistem Chrome hazırlığı gerekir):

```sh
npx playwright test e2e/intake-patient-safety.spec.ts --project=desktop-chrome
```

Yeni testler gerçek kod yollarını sınar: ad karşılaştırma, DICOM baytlarının çözülmesi,
seri ağacı, kaldır düğmesi, sıfır kabul durumundaki kart, hasta kayıt güncellemesi,
gönderim koruması ve API ile tarayıcı etkileşimi. Yalnızca kaynak metninde belirli bir
satırı arayan testler kullanılmaz. Ayrıntılı çalıştırma sonuçları teslim rehberindedir.

## Sonraki paket (6 Aralık 2026): 2, 3 ve 7

### 7 — Klasör sürükleme

Yeni Vaka'ya bırakılan klasör artık içindeki alt klasörlerle birlikte okunur
(`readDroppedFiles`). Okunan dosyalar filtrelenmeden doğrulamaya gider; böylece
reddedilen dosyaların nedeni seçim kartında yine görünür. Klasörden okunan dosyalarda
tarayıcı `webkitRelativePath` alanını boş bırakır. Bu alan giriş yolundan geri yazılır;
aksi halde `T1/IM1.dcm` ile `T2/IM1.dcm` aynı boyut ve tarihteyse yinelenen dosya
sayılıyordu. Aynı düzeltme DICOM Yükle ekranındaki sürüklemeye de yansır. Klasör okunurken
gönderim bekleyen kontrol olarak sayılır; okuma hatası bildirim olarak gösterilir.

### 2 — Karışık tür uyarısı

Dosyaların bir kısmı köpek, bir kısmı kedi diyorsa önceden hiçbir uyarı çıkmıyordu
(tek bir tür bulunamadığı için karşılaştırma atlanıyordu). Artık hasta kontrol kutusunda
"hem köpek hem kedi görüntüsü var" uyarısı görünür. Tür etiketi olmayan veya okunamayan
dosyalar karışık sayılmaz. Uyarı yine bilgilendiricidir, yüklemeyi engellemez.

### 3 — Geç metadata cevabı

Metadata önizlemesi sürerken dosya eklenir, kaldırılır veya seçim temizlenirse, eski
istek sonradan dönse bile önizleme olarak kaydedilmez. Bu önemlidir: önizlemenin
`ingest_id` değeri gönderimde vakanın görüntüleri olarak kullanılır; eski cevap kabul
edilseydi sonradan eklenen dosyalar vakaya girmezdi. Kullanıcıya önizlemeyi yeniden
çalıştırması söylenir. Daha yeni bir önizleme isteği başladıysa eski isteğin ilerleme
yüzdesi ve hata bildirimi de gösterilmez.

Testler: `dicomFolder.test.ts`, `dicomPatientCheck.test.ts`, `DicomIntake.test.ts`,
`NewCase.dicomPreview.test.ts` (eski kodda geç cevap testleri başarısız olur).

## 5–6 (6 Aralık 2026): Yeni Vaka'da 96 dosyadan büyük tetkikler

96 hâlâ görüntüleyicinin ilk seferde çözdüğü dosya sayısıdır, fakat artık bir kesilme
noktası değildir:

- **Başlık okuma:** Seçilen her dosyanın yalnızca başı (64 KB, gerekirse dosyanın
  tamamı ama piksel verisinden önce durarak) okunur (`dicomHeaders.ts`). Sonuç dosya
  başına önbelleğe alınır; dosya eklemek yalnızca yeni dosyaları okutur.
- **Hasta kontrolü tüm dosyalara bakar.** Önceden 97. dosyadan sonraki farklı hayvan
  görülmüyordu. Seri sayısı da tüm dosyalardan hesaplanır.
- **Seri ağacı eksiksizdir.** Çözülmemiş dosyalar "Diğer dosyalar" altına düşmez; kendi
  serisinde `meta` etiketiyle görünür.
- **İhtiyaç anında çözme:** Çözülmemiş bir seriden görüntü seçilince o serinin, seçilen
  görüntü çevresindeki 96 dosyası çözülür ve görüntüleyici oraya gider. "Daha fazla
  yükle" önce izlenen serinin devamını, yoksa sıradaki dosyaları yükler.
- **Artımlı çözme:** Daha önce çözülen dosya yeniden çözülmez.
- **Bellek sınırı:** Çözülmüş pikseller yaklaşık 512 MiB'ı aşarsa en eski istenen ve
  şu an istenmeyen dosyalar bırakılır (geri dönülürse yeniden çözülür). Yeni istenen
  dosyalar ve ilk 96 dosyalık taban asla bırakılmaz.

DICOM Yükle sayfası, vaka görüntüleyicisi ve uzman çalışma alanı bu pakette
değişmedi; son ikisinde Buğra'nın "daha fazla yükle" çözümü zaten var.

Testler: `dicomHeaders.test.ts`, `useDicomViewerState.test.ts` ve
`e2e/intake-patient-safety.spec.ts` içindeki 130 dosyalık senaryo (ikinci hasta 97.
dosyadan sonra).

## Kapsam dışı

9 (bağımlılık güvenliği) ayrı PR'da ele alındı (#225).
Bağımlılık sürümleri ve CI eşikleri bu pakette değiştirilmez.
