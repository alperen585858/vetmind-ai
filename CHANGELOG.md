# Değişiklik geçmişi

Bu dosya [Keep a Changelog](https://keepachangelog.com/tr-TR/1.1.0/) biçimini ve
[Anlamsal Sürümleme](https://semver.org/lang/tr/) kuralını izler.

Yeni bir PR kullanıcının göreceği bir şeyi değiştiriyorsa, `[Yayımlanmadı]` başlığı altına bir satır ekler.
Sürüm çıkarken bu başlık sürüm numarasıyla değiştirilir, `package.json` ve `backend/app/__init__.py`
içindeki sürüm aynı numaraya çekilir ve `vX.Y.Z` etiketi atılır.

## [Yayımlanmadı]

### Eklenenler
- **Yapay zekâ şimdilik yalnızca kedi kafa MR'ında taslak yazar:** diğer vakalar taslaksız, doğrudan uzmana gider ve yeni vaka ekranı bunu göndermeden önce söyler. Dosyada başka bir hayvan veya kafa dışında bilinen bir bölge yazıyorsa yapay zekâ çalışmaz. Kedi kafa MR taslağına başka tür veya bölgenin kaynağı, örnek raporu ve dersi karışmaz. DICOM yükleme ekranı tanınmayan bölgeyi artık "Beyin" saymaz, sorar.
- Model Performansı her görüntü modelinin okuma alanının kaç bulguda kendi metnine ters düştüğünü gösterir.
- Görüntü modelinin okuma alanı kendi metnine ters düştüğünde analiz uyarılarında kaç bulguda olduğu yazılır.

- **TLS vekili arkasında giriş sınırı kişi başına kalır:** `VETMIND_TRUSTED_PROXY` verilince birinin yanlış şifre denemeleri başkalarını bekletmez.
- **Referans değerlendirmesi yanlış konum ve ciddiyetin kaynağını da ayırır:** taraf, vertebra seviyesi, derece ve kesinlik uzman raporu, taslak ve okuma arasında kuralla karşılaştırılır; karşılaştırılamayan hata belirsiz kalır. Hakemin iki kez yazdığı aynı yanlış artık bir kez sayılır, bu yüzden GREEN önceki ölçümlerle doğrudan karşılaştırılmaz.
- **Yanıt vermeyen sunucu ekranı artık süresiz bekletmiyor:** 60 saniye hiç veri gelmezse istek bırakılır ve ekran bunu söyler; bir değişiklik gönderilmişse kaydedilmiş olabileceğini de ekler. Rapor yeniden yazımı, PDF ve toplu işler gibi uzun süren istekler 11 dakika bekler; dosya yüklemede sınır yoktur, yavaş hatta süren indirme kesilmez.
- **Görüntü modeli ventrikül ve orta hat okumalarını alan olarak verir:** simetri, boyut, geniş taraf ve orta hat kayması bulgu metninin yanında ayrı alanlar olarak istenir. Kesitler arası çelişki kontrolü önce bu alanları okur, dil fark etmez; İngilizce rapor modunda da alanlardan çelişki uyarısı çıkar. Alan yoksa eski metin kuralları çalışır; kayıtlı vakalar aynen okunur. Fantom karşılaştırması alanları ayrıca puanlar.
- **Okuma kuralları karnesi iki dili ayrı gösterir:** 872 cümlelik sentetik İngilizce set eklendi; Model Performansı kartı Türkçe ve İngilizceyi ayrı satırlarda sayar. İngilizce bulguları okuyan kurallar yazıldı ama kapalı: denetimde bazı İngilizce cümleleri ters okudular, bu yüzden İngilizce rapor modunda kesitler arası çelişki uyarısı önceki gibi çıkmaz. İçinde yalnız İngilizce bir cümle bulunan bulgu artık Türkçe kurallarla da okunmaz ("not dilated" genişlemiş okunuyordu).
- **Okuma kuralları karnesi:** çelişki uyarılarının dayandığı okuma kuralları 666 sentetik rapor cümlesinde ölçülür; Model Performansı sayfasında konu başına doğru, tersine, kaçan ve uydurulan okumalar ve bir önceki karneyle fark görünür. Gerçek vakalarda doğruluk değildir.
- **Görüntü modelleri fantomlarla karşılaştırılır:** kodla çizilmiş, doğru cevabı bilinen beyin MR fantomları (simetri, ventrikül boyutu, geniş taraf, orta hat kayması, lezyon) okul iş istasyonundaki modellere aynı okuma adımıyla gösterilir; Model Performansı sayfasında her modelin doğru okuması, kendisiyle çeliştiği, tarafı ters söylediği, uydurduğu ve süresi görünür. Kontrollü bir testtir, klinik doğruluk değildir; gerçek hasta verisi kullanılmaz.
- **Radyoloğun çelişki kararı taslağa yansır:** modellerin çeliştiği bir bulguda radyolog karar verdikten sonra "Yapay zekâ ile yeniden yaz" denirse taslak yalnızca geçerli sayılan okumayı yazar; reddedilen okuma taslağa girmez. "Karar verilemiyor" ve karar verilmemiş çelişkilerde taslak iki olasılığı yazmaya devam eder. Kayıtlı model çıktıları değişmez.
- **Model çelişkisine radyolog karar verir:** Modeller sekmesinde iki model bir bulguda çeliştiğinde "Hangi okuma doğru?" sorulur (bir model / hiçbiri / karar verilemiyor, not ile); karar değiştirilebilir, eskisi saklanır. Yapay zekâ taraf seçmez, rapor metni değişmez. Karar verilmemiş çelişki varsa onay penceresi bunu gösterir ve rapor ancak çelişkiler karara bağlanınca ya da uzman "gördüm" diye işaretleyince onaylanır. İş listesindeki çelişki işareti artık yalnızca karar bekleyenleri sayar; Model Performansı sayfası her modelin çelişkilerde kaç kez haklı çıktığını gösterir.
- **Taslak uyarıları İngilizce arayüzde İngilizce:** uzmanın gördüğü kontrol uyarıları artık seçilen dilde yazılır; "tek taraflı okuma" uyarısı da ham metin yerine açıklamasıyla görünür.
- **Uydurma güvenlik uyarısı taslakta kalmaz:** hiçbir DICOM kontrolü uyarı vermediyse yapay zekânın yazdığı "Güvenlik uyarısı" satırı taslaktan çıkarılır; çıkarılan metin radyoloğa uyarılar kutusunda gösterilir. Radyoloğun kendi yazdığı ya da istediği uyarıya dokunulmaz.
- Veteriner, gönderdiği vakanın uzmanda sırada mı beklediğini yoksa uzmanın başladığını mı vaka sayfasında görür.
- Söz verilen süre geçince vaka sayfası uzmana soru sormaya tek tıkla götürür.
- Sahiple paylaşım e-postası, vakada kayıtlı sahip adresine hazır gelir.
- "Kontrol çekimi gönder" yeni vakayı önceki vaka numarası ve uzmanın notuyla doldurulmuş açar.
- **3B lezyon boyama (MR ve BT):** uzman lezyonu kesit kesit boyar; voksel sayısı ve cm³ hacmi görüntünün kendi ölçülerinden hesaplanır. Ölçü eksikse, kesit atlanmışsa ya da aralık düzensizse hacim yazılmaz, nedeni söylenir. Lezyonlar vakada saklanır, sonradan düzeltilebilir ve rapor onaylanınca kilitlenir. Röntgen ve mevcut ölçümler değişmedi.
- **Yönetici ana sayfası yenilendi:** sistemin çalışıp çalışmadığı, vakaların hangi aşamada olduğu ve yöneticiyi bekleyen işler ilk bakışta görünür; teknik ayrıntılar Sistem Durumu sayfasında kaldı, açılmayan vaka bağlantıları kalktı.
- **Yeni tasarım denemesi:** demo hesaplardaki `tasarim@demo.local` (Dr. Tasarım) ekranları giriş sayfasının renkleriyle, daha sade bir görünümle açar; diğer hesapların görünümü değişmez.
- **Yeni logo:** gölgesi arkasına düşen V harfi; menüde, tanıtım ve giriş sayfalarında, rapor başlığında ve tarayıcı sekmesinde eski işaretlerin yerini aldı.
- Korumalı kurulumda yüklenen dosyalar şifrelenmiyorsa Sistem Durumu sayfası ve sunucu günlüğü bunu uyarı olarak yazar.

### Değişenler

- İş istasyonundaki görüntü modeli sunucusu makineyle birlikte kendiliğinden açılır, çökerse yeniden başlar (#533).
- Redis (RQ) ile çalışan kurulumda sırada bekleme artık analizin süre sınırından düşmüyor; süresi dolan ya da yarıda kesilen analizin vakası kapanıyor. `VETMIND_RQ_JOB_TIMEOUT_S` artık işçinin ortamında verilir, API'de değil (#528).
- Sunucu yeniden başlayınca sırada bekleyen analizler kapanmıyor, aynı sırayla devam ediyor. Yalnız başlamış analizler yeniden başlatılmalı (#528).
- Korumalı kurulum, herkesçe bilinen varsayılan veritabanı şifresiyle (`vetmind`) artık başlamaz; şifre `.pgpass` gibi bir dosyadan gelse de fark edilir. Bu şifreyi kullanan kurulumda önce veritabanındaki şifre (`ALTER USER vetmind PASSWORD '...'`), sonra `VETMIND_DB_PASSWORD` ya da `VETMIND_DATABASE_URL` değiştirilir.
- **Yoğunlukta analiz sıraya girer:** aynı anda çok analiz istenince fazlası hata vermez, sırasını bekler ve kendiliğinden başlar. Bekleme ekranı önünüzde kaç analiz olduğunu gösterir; beklerken durdurulabilir. Aynı anda çalışan analiz sayısı varsayılan olarak 2'dir (önceden 8).
- **Kalan süre iki görüntü modeliyle de görünür:** aynı modellerle bitmiş, benzer büyüklükte en az üç analiz varsa tahmin onlardan hesaplanır.
- **E-posta sunucusu yoksa ekran bunu söyler:** kayıt ve şifre yenileme sayfaları gelmeyecek bir e-postayı bekletmez, yöneticiye yönlendirir.
- Görüntü modeli bulgu yazmadığında taslağa eklenen notlar artık sade Türkçe; "BRAIN", "VLM" gibi kodlar çıkmaz.
- **Kesitler arasında çelişen okumalar sabit ifadeyle yazılır (#485):** görüntü modeli aynı yapıyı bir kesit grubunda "simetrik", başka bir grupta "asimetrik" okursa, taslağın bulgular bölümünde bu konuyu artık yazar model değil uygulama yazar: iki okuma, dayandıkları bulgular ve uzman değerlendirmesi gerektiği. Değerlendirme (raporun özeti) bu konuda hiçbir şey söylemez: o yapıdan söz eden her kısım, ifadesi ya da kaynak işareti ne olursa olsun çıkarılır ve yerine sabit "kesin yargı verilmemiştir" cümlesi gelir; orada geçen başka bulgular kendi satırıyla geri eklenir. Bulgular ve öneriler bölümlerinde yalnızca bir okumayı söyleyen kısım çıkarılır; cümlenin geri kalanı (başka bulgular, aynı yapıyla ilgili "kanama yok" gibi notlar) kaynak işaretiyle kalır. Bulgularda, tanınmayan ifadeli ve işaretsiz tek taraflı bir cümle kalabilir; dayanak uyarısı ve uzman onayı son güvencedir. Hangi okumanın doğru olduğunu söylemez. Ayrıca "kayması yoktur", "değildir" gibi olumsuzluklar artık doğru okunur (önceden "kayma var" sayılıyordu).
- **Uzmanlık Modülleri sayfası gerçek model kaydını gösterir:** uydurma uzmanlık kartları yerine sunucuda kayıtlı modeller listelenir: gerçek mi mock mu, açık mı, hangi modalite ve bölge, kaç kez çalıştı, model çelişkilerinde radyolog kararları. Yüklenemezse sayfa bunu söyler ve yeniden denemeyi sunar.
- **Rapor yazımı Türk Radyoloji Derneği rehberine uyar:** kısa ve tekrarsız cümleler, tanısız bulgular, önem sırasına göre sonuç/yorum. Taslaklarda seri/kesit numarası, görüntü sayısı, alan gücü gibi gereksiz teknik ayrıntı istenmez; kısmi inceleme ve güvenlik uyarıları kalır.
- **Omurga MR taslağı kısaldı:** her bulgu bir kez yazılır, boş başlık kalmaz, ırk yatkınlığı sonuçta değerlendirilir. Değerlendirilmemiş yapıya "olağan" denirse ya da şüpheli bulgu kesin yazılırsa taslak düzelttirilir; kalırsa radyolog uyarılır.
- PDF'te ve ekrandaki raporda "Klinik Bilgi" başlığı var; önceki tetkikle karşılaştırma sonuçtan önce gelir. Rapor sayfasında ve paylaşılan raporda `[F1]` gibi kaynak işaretleri artık görünmez.
- Uzman bir sonucu acil işaretlediyse raporun ve PDF'in sonunda "Acil bildirim" yazar: not, işaretlenme zamanı ve okunduğunun onaylanıp onaylanmadığı. Sonraki ek raporlarda da görünür.
- Uzman yanlışlıkla verdiği acil işaretini vaka sayfasından gerekçe yazarak geri çekebilir. Gönderen hekime bildirilir; eski raporun altında geri çekildiği yazar, yeni sürümlerde uyarı çıkmaz.

### Düzeltilenler

- **Yüklenemeyen liste "yok" demez:** radyolog değiştirme penceresi, vaka geçmişi ve vaka listesi kartları yükleme hatasını söyler ve yeniden denetir; kartlar "0 · sorunlu vaka yok" yerine çizgi gösterir. Vakadan vakaya geçince önceki vakanın geçmişi görünmez. "Okundu" işareti kaydedilemeyince açılan konuşma kapanmaz.
- İngilizce ekranlar tekil sayıda doğru yazar ("1 open case"); Sistem Durumu'ndaki model kartı ve iki ekran okuyucu etiketi seçilen dilde. Safari'de PDF ve yedek kod indirme bozulmaz.
- **Onay e-postası onay kaydedildikten sonra gider:** kayıt çakışmayla reddedilirse veterinere "rapor hazır" e-postası gitmez; yavaş e-posta sunucusu artık diğer kayıtları bekletmez.
- **Redis'e ulaşılamazsa analiz takılı kalmaz:** iş kapanır, vaka önceki durumuna döner ve ekran "kuyruğa ulaşılamıyor, yeniden deneyin" der.
- **İptal isteği kaybolmaz:** analiz başka bir süreçte çalışırken gelen iptal, ilerleme kaydıyla silinmez.
- **Sahip notu yalnızca onaylı rapordan konuşur:** hazır şablon "belirgin bir sorun bildirilmedi" ya da "değişiklikler var" kararını onaylı rapora değil yapay zekâ bulgularına göre veriyordu; artık kendi kararını vermez, açıklamayı veteriner hekime bırakır. "demonstrate", "nasal passage" gibi sıradan kelimeler geçen onaylı cümleler artık atılmaz; yerine onaylanmamış yapay zekâ metni konmaz.
- **Uzman dersleri kendi kliniğinde kalır:** başka kliniğin radyoloğu dersleri listeleyemez, değiştiremez, silemez; taslaklar yalnızca kendi kliniğinin derslerini alır. Eski dersler kaynak vakalarının kliniğine bağlanır.
- **Konumdaki büyük "İ" sol/sağ çelişkisini gizlemez:** "İntervertebral" ile "intervertebral" yazan iki model artık aynı yeri okumuş sayılır.
- **Taslak kontrolü yaygın Türkçe kalıpları da yakalar:** "lezyon saptanmamıştır", "izlenmemiştir", "görülmedi", "çalışma normaldir", "tanısı konulmuştur", "tanı kesindir" ve "kesin olarak" uyarı verir.
- **Tek taraf adı geçen bulgu "her iki" yüzünden iki taraflı sayılmaz:** "Sol … simetrik olmayan …" ya da "Left …; both endplates …" sol kalır, taslakta tarafın değişmesi uyarı verir.
- **"sakrum (S1)" kaynak atfına dönüşmez:** parantez içindeki tek başına S1 omur olarak kalır.
- `VETMIND_MAX_CONCURRENT_ANALYZE` Docker kurulumunda etkisizdi; artık `.env` dosyasından okunur (#529).
- Korumalı kurulumun belgesi tamamlandı: ilk yöneticiyi açma, e-posta ayarları ve çalışan yedekleme komutu (#532).
- **Fantom karşılaştırmasında iyi sonuç boş sonuçla değişmez:** `phantom_benchmark.py --into`, bütün partileri hata veren ya da zaman aşımına uğrayan bir modeli ölçülmüş satırının yerine koymaz; aynı ölçümde yanıt veren diğer modeller yine birleşir. Model Performansı kartı, bir modelin hangi sunucu ayarıyla ölçüldüğünü de gösterir.
- **Fantom karşılaştırmasında dördüncü model de ölçüldü (#523):** `ministral-3:14b`, `GGML_CUDA_DISABLE_FUSION=1` ayarıyla açılan geçici bir Ollama'da çökmeden ölçüldü (ayar artık iş istasyonunun kendi Ollama'sında da var); Model Performansı kartında hatalı partiler yerine gerçek sonucu görünür.
- Gerçek görüntü modeli kuruluyken izni ya da onayı eksik bir vaka artık örnek bulgularla tamamlanmış görünmüyor. Elle incelemeye düşüyor; vaka ve işlem sayfası nedenini vakayı yükleyen veterinere de yazıyor (#531).
- Analiz kapsamı uyarılarındaki "VLM", "decode", "bütçe", "metadata/envanter" gibi teknik kelimeler sadeleşti; programın eklediği notlar İngilizce raporda İngilizce çıkıyor (#530).
- **Okuma kuralları test setinde hiçbir cümleyi tersine okumuyor:** karne 8 tersine okuma buldu ("normal genişlikte" genişlemiş, "yer değiştirmemiş", "kaymadan düzdür", "kaymayı düşündürmez" kayma var okunuyordu); hepsi düzeltildi. Ayrıca "soldan daha geniş" gibi karşılaştırmalarda geniş taraf, "orta hat ortada", "falx orta hatta", "orta-hat" yazımı ve kontrol listesi satırları okunur; "dışlanamaz", "önerilir" gibi çekinceli cümleler okuma vermez; aynı cümlede iki yönlü okuma karar vermez. Bulgunun ardından gelen öneri ("orta hat sola kaymış, takip önerilir") artık bulguyu gizlemez; yalnız önerinin geçtiği parça okunmaz. Ölçülen 534 cümlede doğru okuma 2040/2136'dan 2094/2136'ya çıktı (bu durumlar için eklenen cümlelerle 666 cümlede 2622/2664). Bir bulgudan sonra gelen öneri ("…olduğundan kontrol önerilir", "…kaymıştır, klinik korelasyon için kontrol önerilir") bulguyu silmiyor; yalnızca bir olasılık hakkındaki öneri ("…açısından kontrol önerilir") bulgu sayılmıyor. Yeni taraf kuralı taraf bulamadığında main'in eski kuralı, güvenli istisnalarla, okumaya devam ediyor. "Lateral ventriküller geniş, sol daha belirgin" ve "…, sağ tarafta belirgin" genişlemenin tarafını okur. "Genişlememiş" artık genişlemiş, "sağ daha geniş değil" artık sağ daha geniş, "simetrisi bozulmamış" ve "daralmamış" artık asimetrik, "eşit olmayan genişlikte" artık simetrik okunmaz; "genişliği artmış", "normalden fazla", "normal sınırların (hafif) üzerinde", "normal ölçüleri aşıyor" genişlemiş okunur; "…üzerinde / fazla / aşıyor" geçen bir cümle hiçbir zaman normal boyut okunmaz; "Lateral ventriküller asimetrik, kitle etkisi izlenmedi" artık simetrik değil asimetrik okunur (bir olumsuzlama tamamlanmış bir ifadenin üstünden geriye uzanmaz: virgül, "olup" ve "ve" sınırlarında durur; "genişleme ve asimetri yok" gibi listeler yine bütünüyle olumsuzlanır; bu hatalar main'de de vardı); "soldan daha geniş izlenmemektedir" taraf vermez; "sağ lateral ventrikülden", "sola kıyasla / oranla / nazaran" karşılaştırılan taraf sayılır. Set dışındaki yazımlarda hâlâ hata olabilir; yeni bir hata bulununca önce sete eklenir.
- **Analiz artık bilgi tabanı yüzünden durmuyor:** arama sunucusu geçici bir sunucu hatası (5xx) döndürürse bir kez daha denenir; arama yine de yapılamazsa taslak kaynaksız yazılır ve uzman ekranındaki kaynak kutusu bunu söyler. Önceden görüntüler okunmuş olsa bile bütün analiz başarısız oluyordu.
- **Kesintide yazılan rapor metni kaybolmaz:** otomatik kayıt sunucuya ulaşamazsa 15 saniyede bir ve ağ geri gelince kendiliğinden yeniden dener. Kaydedilemeden vakadan çıkılırsa metin bu sekmede saklanır ve vaka yeniden açılınca geri gelir; rapor bu arada değiştiyse üzerine yazılmaz, bu söylenir.
- **Sonucu kaydedilemeyen analiz takılı kalmaz:** analiz bittiğinde veritabanına ulaşılamıyorsa sonuç veritabanı dönünce kaydedilir; kaydedilemiyorsa analiz başarısız sayılır ve yeniden başlatılabilir. Önceden vaka, sunucu yeniden başlayana kadar "analiz ediliyor" görünürdü.
- **Yüklenemeyen vaka "bulunamadı" demez:** sunucuya ulaşılamadığında uzman çalışma alanı bunu söyler ve "Yeniden dene" düğmesi gösterir.
- **Yeniden yazılan taslak doğru bulguyu kaynak gösterir:** radyologun çelişki kararı bir bulguyu çıkarınca kalan bulguların `[F#]` numaraları kayıyordu; önceki taslaktan alınan cümle başka bir bulguyu gösterebiliyordu. Önceki taslaktaki ve radyologun notundaki numaralar artık yeni listeye çevrilir, çıkarılan bulgunun numarası silinir. Kaynak numaraları (`[S#]`) için de aynısı geçerlidir.
- **Olumsuz kayma fiilleri "kayma yok" okunur:** "orta hat kaymamış / kaymamıştır / kaymadı / kaymıyor", "şift göstermiyor" ve "şift olmaksızın" artık kayma var sayılmaz ("kayma", "kaymamış"ın başı olduğu için tersine okunuyordu). "Orta hat normal konumda değil" normal okunmaz.
- **Orta hat, modellerin yazdığı gibi okunur:** "şift izlenmiyor", "orta hat düzdür / düzgün", "orta hat yapısı korunmuş", "kayma izlenmemektedir" artık "kayma yok" sayılır; uygulamanın kendi istediği "orta hat şifti izlenmedi" de. Böylece kesitler arasında orta hat bir yerde kaymış, bir yerde bu sözlerle yerinde okunduğunda çelişki yakalanır ve taslakta kodun sabit cümlesiyle yazılır. Bulgu fantom karşılaştırmasından geldi.
- **Ayarlar:** kayıt sürerken ya da dil değiştirilirken yapılan başka bir değişiklik artık silinmez; "Kaydet" açık kalır ve değişiklik kaydedilebilir.
- **Küçük telefon (320 px):** üst çubuk ve veteriner ana sayfası ekrana sığar; bildirim paneli artık ekranın dışına taşmaz.
- Ayırıcı tanı listesi, model tanı adını başka bir alan adıyla döndürdüğünde artık boş kalmaz.
- **Bilgi tabanı araması:** "siringomiyeli" ve "syringomyelia" artık sonuç getiriyor; "fatura ödeme" gibi ödeme sorularında ödem kaynakları çıkmıyor.
- Vaka sayfasındaki "bu tür raporlar genelde ne kadar sürer" bilgisi, yeterli onaylı rapor olduğunda artık görünür; öncelik sunucuya yanlış adla gidiyordu.
- Ollama kapalıyken açılan sunucu, bilgi tabanının bge-m3 ile kurulmuş indeksini artık daha zayıf yöntemle yeniden yazmaz. Bu durumda kaynaklar yalnız aranır; değiştirmek için Ollama'yı açıp sunucuyu yeniden başlatmak gerekir.
- Bilgi Tabanı araması ve taslak kaynakları artık kitapta olup Türkçe adı tanınmayan konuları da bulur (ör. tükürük bezi, hipofiz, böbrek üstü bezi, dirsek).

## [0.3.0] - 2026-12-21

### Eklenenler

- Yeni vakada onay kutusu işaretlenmeden "Gönder" basılamaz ve eksik olan söylenir.
- Takip kalitesi kartında uyarı olan kutudaki "Vakaları göster", sayfadaki takip listesine götürür.
- Uzman yanıt süresi her yerde sunucudaki ayarla aynı gösterilir (24/48 saat sabit değil).
- Fiyatı girilmemiş rapor varsa klinik sahibi neden toplamda olmadığını görür; yönetici fiyat listesine tek tıkla gider.
- **Hatanın kaynağı:** Model Performansı, uzman raporuyla karşılaştırmada her hatanın görüntü okumadan mı yoksa rapor yazımından mı geldiğini hata türü ve vaka bazında gösterir. Kaynağı bilinemeyen hata "belirsiz" yazılır.

- Uzman "AI taslağına dön"e yanlışlıkla bastıysa 20 saniye içinde kendi metnine geri dönebilir.
- Taslak kontrolünün uyarıları, ilgili cümlenin altında da işaretlenir.
- Uzman, raporda geçen kontrol aralığını onayda tek tıkla eklediğinde sebep kutusu da o cümleyle dolar.
- Çekime birebir uyan tek kayıtlı rapor şablonu, menü açılmadan tek tıkla uygulanabilir (geri alınabilir).
- Gönderilmiş görüntülü vakada yanlış seçilen bölge veya modalite, uzman başlamadan düzeltilebilir; eski AI sonucu silinir ve vaka doğru bölgeyle yeniden analiz edilir.

- Veteriner, gönderdiği vakayı uzman taslağa başlamadan önce sebebiyle geri çekebilir; vaka uzmanın listesinden çıkar ve uzmana haber verilir.
- Yanlışlıkla basılan "Sahibiyle paylaşıldı" bir gün içinde geri alınabilir.
- Sahibin açtığı rapor bağlantısı, veterinerin bu rapordan yazıp onayladığı sade açıklamayla başlar; altında uzman raporu durur.
- **Modele giden kesitler görünür:** Modeller sekmesi, görüntü okuyan her modelin altında hangi kesitlerin gönderildiğini, hangilerinin gönderilemediğini ve nedenini, her bulgunun da hangi kesitte okunduğunu gösterir. Yalnızca radyolog görür; eski analizlerde bu kayıt yoktur.
- **Sınırlı kaynak araması kutuda yazılır:** model sunucusu kapalıyken bilgi bankası araması başvuru kitabını (CT/MRI atlası) okuyamaz; "Kullanılan kaynaklar" kutusu artık bunu ayrıca söyler, "kaynak kullanılmadı" tek başına kalmaz. Taslak, aramanın sınırlı olup olmadığını kaydeder (`generation.rag_search_limited`); eski taslaklarda satır görünmez.
- **Analizde tahmini kalan süre:** analiz ekranı yaklaşık kaç dakika kaldığını aralık olarak yazar. Tahmin, o analizin kendi hızından ya da kliniğin aynı modelle yaptığı son analizlerden gelir; yeterli ölçüm yoksa sürenin henüz belli olmadığını, beklenen aşılırsa uzun sürdüğünü söyler.
- **Kullanılan kaynaklar rapor ekranında:** radyoloğun rapor ekranında, taslağın hemen üstündeki kısa kutu yapay zekâ taslağının dayandığı bilgi bankası kaynaklarını [S1], [S2] etiketleriyle listeler; bir kaynağa tıklayınca metni açılır. Kaynak kullanılmadıysa bunu yazar. PDF değişmez.
- **Görüntü büyüdü, okuma ekranı sadeleşti:** radyolog bir vakayı açınca menü çekilir, görüntü kendisine ayrılan yeri doldurur; araçlar solda tek sütunda, rapor sağda durur. "Reddet" ve "Revizyon" artık "Diğer işlemler" altındadır. Ölçümler ve işaretler yerinde kalır.
- **Biten vaka sonucuyla açılır:** görüntü ile radyoloğun yazdığı sonuç yan yana, kısa geçmiş ve uzmana yazma alanı altında; telefonda aynı sıra ve altta sabit düğmeler. Onaylı rapor sayfasında soru kutusu raporun altındadır.
- **Veterinerin ana sayfası:** her işin yanında tek düğme, sağda yoldaki raporlar ve kalan süreleri. Grafikler kalktı. Rapor artık yalnızca "Sahibiyle paylaşıldı" seçilince paylaşılmış sayılır; açmak yetmez.
- **Gönderilen vakada düzeltme:** veteriner, uzman karar verene kadar vaka sayfasında hasta adını, ırkı, cinsiyeti, kısırlığı, yaşı, kiloyu, şikâyeti, öyküyü ve ilaçları düzeltebilir. Tür yalnızca analiz başlamadan değişir. Her düzeltme vaka geçmişine hangi alanların değiştiğiyle yazılır; uzman karar verdikten sonra bilgiler değişmez, klinik not eklenir. Kayıtlı hasta kartı bu düzeltmeyle değişmez.
- **Hasta bilgileri DICOM dosyasından:** yeni vakada görüntüler hasta adımında seçilebilir; boş bıraktığınız ad, sahip, tür, ırk, cinsiyet, kısırlık, yaş ve kilo dosyanın içindeki bilgiyle dolar, neyin doldurulduğu yazılır. Yazdığınız ya da seçtiğiniz alan hiçbir zaman değişmez; dosyalar birbirini tutmuyorsa o alan boş kalır. Doldurma bütün dosyalar okunduktan sonra yapılır; sonradan başka bir hayvanın dosyası eklenirse dosyadan gelen değer geri alınır. Seçilen dosyalar yükleme adımında hazır bekler.
- **Sorular menüde:** veteriner "Uzmana Sor", radyolog "Veteriner Soruları" sayfasından soru sorar, yanıtlar ve gelen yanıtı okur; vakayı tek tek açmak gerekmez. Menüdeki sayı yanıt bekleyen soruları ve yeni yanıtları gösterir. Radyoloğu henüz belli olmayan vakadaki soru, kliniğin bütün radyologlarına görünür.
- **Görüntüye kalınan yerden dönüş:** radyolog vakayı yeniden açınca görüntü aynı seri, kesit, yakınlaştırma ve pencere ayarıyla gelir; aynı tarayıcıda, çıkış yapılana kadar (#411).
- **Anahtar görüntüler:** radyolog önemli kesitleri işaretler, listeden tek tıkla açar ve rapora görsel olarak ekler; rapor onaylanınca değişmez (#411).
- **Karşılaştırmada kayıtlı ölçümler:** yan yana karşılaştırma, iki tetkikin saklanan ölçümlerini radyoloğa gösterir; oradan değiştirilemez (#411).
- **Kalıcı ölçümler:** radyoloğun görüntüleyicide bitirdiği mesafe, açı, VHS, kord ölçümleri ve oklar vakada saklanır; sayfa yenilenince ya da başka cihazda açılınca yerinde kalır. Her okuyucunun ölçümü kendine aittir, başkaları yalnızca görür; rapor onaylanınca ölçümler değişmez.
- **İş listesinde model çelişkisi:** son analizde modelleri çelişen vakalar işaretlenir ve tek tıkla süzülür. Süzgeç yalnızca böyle bir vaka varsa görünür; veteriner hekime gösterilmez.
- **Vakanın sonucu:** klinik, onaylı raporun ardından ameliyatın, patolojinin ya da seyrin ne gösterdiğini yazar; raporu hazırlayan radyoloğa haber gider. Rapor değişmez.
- **Sekmede bildirim sayısı:** okunmamış bildirim varsa tarayıcı sekmesinde sayısı görünür; başka sekmede çalışırken de fark edilir.
- **Unutulan kontrol hatırlatması:** rapor "4 hafta sonra kontrol önerilir" diyor ama hatırlatma seçilmemişse onay penceresi cümleyi gösterir ve tek tuşla eklemeyi önerir.
- **Radyolog kendi iznini girer:** Ayarlar sayfasında izinli olduğu son günü yazar; o güne kadar yeni vakalar kendiliğinden ona verilmez.
- **Raporlar kendi GPU sunucumuzda:** rapor taslağı (Qwen3 8B) ve bilgi kaynağı araması (bge-m3) Tailscale üzerinden uzak GPU iş istasyonundaki llama.cpp sunucusunda çalışabilir; vaka metni dış servise gitmez. Sunucu hazır değilken ya da yanıt vermezse taslak ve arama otomatik olarak mevcut sağlayıcıyla (ör. Gemini) devam eder; hazır olunca kendiliğinden geri döner. Taslağı hangi modelin yazdığı raporda görünür. Uzman onayı ve rapor denetimi aynı kalır.
- **Sahibiyle paylaşılacak rapor bağlantısı:** onaylı vakada veteriner tek tuşla bağlantı oluşturur, kopyalar ya da WhatsApp / e-posta metnine koyar; bağlantı süresi dolana ya da iptal edilene kadar açılır. VetMind AI hiçbir şey göndermez.
- **Modeller uyuşuyor mu, vakanın üstünde:** birden fazla model çalıştıysa tek satır, kaç bulguda çeliştiklerini, uyuştuklarını ve hangilerini tek modelin bildirdiğini söyler; tıklayınca Modeller açılır. Uyuşmaları bulgunun doğru olduğunu göstermez.
- **Modeller nerede yanılıyor:** Model Performansı sayfası, uzman kararlarını bölgeye ve bulgu türüne göre model model sayar. Sıralama ya da klinik doğruluk ölçümü değildir.
- **Zıt taraf artık "aynı bulgu" görünmez:** iki model aynı yer için biri sol, biri sağ yazdıysa, taraf yalnızca açıklamada geçse bile "Olası çelişki" olur. Metinlerden biri "izlenmedi" diyorsa ya da taraflar tam tutmuyorsa satır "Ayrıntı farklı" yazar.
- **Yönetici paneli bütün vakaları sayar:** vaka sayısı, durum grafiği ve son vakalar artık tarayıcıdaki vaka belleğinden değil sunucudan gelir; Modüller sayfasındaki vaka sayısı da öyle. Büyük kurulumda 5 000'den sonraki vakalar da sayılır.
- **Klinik panelinde geciken raporlar bütün kliniği kapsar:** geciken ve 12 saat içinde dolacak raporlar, bekleyen rapor sayısı ve son vakalar araması sunucudan gelir; büyük klinikte de eksik kalmaz.
- **Ekibim sayfası bütün vakaları sayar:** her radyoloğun ve veteriner hekimin açık, geciken ve tamamlanan vaka sayıları ile atanmamış vakalar sunucuda sayılır; büyük klinikte de eksik kalmaz. Klinik panelindeki ekip özeti de aynı sayıları gösterir.
- **Aynı bulguyu farklı yazan modeller yan yana:** Modeller sekmesi, türü ve yeri (taraf, omur düzeyi) uyuşan bulguları "Benzer bulgu, farklı yazılmış" olarak tek satırda gösterir; örneğin "C5-C6" ile "C5-6 disk aralığı". Komşu diskler, karşı taraflar ve emin olunamayanlar ayrı kalır.
- **Paneller sunucudan:** radyolog panelinin sayıları, kuyruk tablosu ve modalite dağılımı, kenar menüdeki iş listesi rozeti ve üç paneldeki 7 günlük grafik artık tarayıcıdaki vaka belleğinden değil sunucudan gelir; büyük klinikte 5 000 vakadan eskiler de sayılır ve grafik günleri izleyicinin saatine göre ayırır.
- **Yeni model sürümü öncekinden iyi mi:** uzmanların model bulgularına verdiği kararlardan kimliksiz bir test seti çıkarılır ve iki sürüm bunun üzerinde karşılaştırılır; gerileme Model Performansı sayfasında açıkça yazar. Klinik doğruluk ölçümü değildir.
- **Büyük kuyrukta hızlı iş listesi:** radyolog iş listesi açılışta yalnızca ilk 50 vakayı ve sekme sayılarını sunucudan alır, gerisi "daha yükle" ile gelir; arama tür, modalite, bölge ve vaka numarasında bütün kuyruğu tarar. Liste alınamazsa boş liste yerine hata ve Yeniden dene görünür.
- **Sessiz kalan PACS bağlantısı:** cihazdan yedi gündür tetkik gelmediyse Gelen Tetkikler sayfası bunu sarı bir işaretle ve bakılacak yerle söyler.
- **Onaydan sonra sıradaki vaka:** radyolog bir raporu onaylayınca, kendisinde bekleyen en acil vaka tek tıkla açılır; onaylı rapor da bir tık uzakta. Çalışma alanındaki Önceki / Sonraki düğmeleri artık yalnızca inceleme bekleyen vakalarda, aciller önde gezer.
- **Raporda kliniğin adı:** klinik sahibi adı Ayarlar sayfasında bir kez yazar; yeni vakaların raporunda ve PDF'inde görünür, önceki raporlar değişmez.
- **Yeni klinik için ilk adımlar:** klinik sahibinin panelinde ilk rapora kadar kalan adımlar (klinik adı, veteriner hekim, radyolog, ilk vaka) görünür; hepsi tamamlanınca kaybolur.
- **Klinikler listesi:** yönetici panelinde her kliniğin son 30 günü kendi önceki 30 günüyle karşılaştırılır; vakası azalan ya da duran klinikler en üstte durur.
- **Radyolog izni:** klinik sahibi, ekipten bir radyoloğun izinli olduğu son günü girer; o güne kadar yeni vakalar kendiliğinden ona verilmez, elle verirken de izinli olduğu görünür.
- **Rapor genelde ne zaman gelir:** uzman incelemesindeki vakada, benzer öncelikteki raporların son 90 günde ne kadar sürdüğü yazar; yeterli rapor yoksa hiçbir şey yazmaz.
- **Onaydan önce son bakış:** onay penceresi, sonuçla bulgular arasındaki çelişkileri (sağ/sol, omur düzeyi, ölçü) ve hasta kaydına uymayan tür ya da cinsiyeti cümlesiyle gösterir. Kliniğin uzmana yazdığı soru da orada görünür. Yalnızca hatırlatır; onayı engellemez, yapay zekâ kullanmaz.
- **Mesafe ölçümünü rapora ekleme:** görüntüde ölçülen mesafe, istenirse adıyla (ör. kitle), seri ve kesit bilgisiyle tek tıkla Bulgular bölümüne yazılır; yalnızca ölçeği bilinen görüntülerde.
- **Kapatılan kontrol önerisini geri alma:** yanlışlıkla kapatılan kontrol önerisi vaka sayfasından yeniden açılır; radyoloğun tarihi değişmez.
- **Kontrol tarihini takvime ekleme:** vaka sayfasından tek tıkla takvim dosyası iner; telefon ve bilgisayar takvimleri açar.
- **Takip listesinin tamamı:** uzun listelerde gizlenen acil bulgu ve kontroller artık "Tümünü göster" ile açılır.
- **Önceki raporu yerinde okuma:** hastanın önceki tetkiklerinde onaylı raporun tamamı, yazılan rapordan çıkmadan açılır.
- Vaka listesi süzme, sayma ve CSV dışa aktarmayı sunucuda yapar: liste ilk açılışta tek sayfa çeker, büyük bir klinikte de bütün vakalar filtrelenir ve CSV'ye girer.
- Uygulama ilk açılışta daha az indirir: Türkçe metinlerin yalnızca kabuk, giriş ve hata metinleri ilk pakette, gerisi ayrı yüklenir (ilk yükleme 157 KB → 128 KB gzip).
- Her isteğe istek numarası (`X-Request-ID`); sunucu hatalarında kullanıcıya kısa numara gösterilir.
- JSON loglar, Prometheus metrikleri (`/metrics`) ve isteğe bağlı Sentry hata takibi (hasta verisi gönderilmez).
- Yedekleme ve geri yükleme betikleri (`scripts/backup.sh`, `scripts/restore.sh`), operasyon runbook'u.
- Depo düzeni: değişiklik geçmişi, Dependabot, PR ve hata bildirimi şablonları, güvenlik politikası.
- **PACS bağlantısı:** klinik PACS'ı / cihazı çekimleri DICOMweb STOW-RS ile kendisi gönderir; çalışmalar
  ana sayfada "Gelen tetkikler" listesine düşer ve tek tıkla vaka formu dolu açılır. Ayarlar'da
  klinik sahibi için bağlantı anahtarı (bkz. `docs/PACS_BAGLANTISI.md`).
- CI'da backend tip kontrolü (yalnızca yeni hatalarda kırılır) ve %85 test kapsamı alt sınırı; katkı rehberi.
- **Otomatik radyolog atama:** sistem yöneticisi Radyologlarım sayfasında kural tanımlar (klinik, modalite, bölge,
  yalnızca acil → radyolog); kurala uymayan vakalar en az açık vakası olan radyoloğa gider. Başka kliniğin
  radyoloğu atanmaz, elle yapılan atama değişmez.
- **Radyoloğu değiştir:** açık bir vakanın radyoloğu vaka sayfasından ve geciken vakalar listesinden değiştirilebilir;
  yalnızca vakayı görebilen aktif radyologlar seçilebilir, yeni radyoloğa bildirim gider, neden vaka geçmişine yazılır.
- Veteriner menüsünde "Gelen Tetkikler" sayfası: bekleyen çalışma sayısı, bağlantı durumu ve son gönderim zamanı.
- **Görüntüleyici daha hızlı açılır:** ilk görüntüler diğerleri yüklenirken görünür, kontrast sürüklemesi akıcıdır. Röntgende hazır pencere ayarları artık dosyanın kendi penceresi ve kontrast adımlarıdır; BT ayarları BT'de kalır. Vaka değişirken önceki hastanın görüntüsü hiç gösterilmez.

### Değişenler
- **Onayda çelişkiler atlanamaz:** onaylanacak metinde taraf, seviye, boyut, tür ya da cinsiyet çelişkisi varsa onay penceresi her notu ayrı ayrı işaretletir; açık ciddi kontrol uyarıları da bir kutuyla onaylanır. Sunucu notları onaylanan metin üzerinde yeniden hesaplar, işaretlenmemiş not varsa onayı reddeder ve hiçbir şeyi değiştirmez. Bilerek onaylanan notlar inceleme geçmişine yazılır; denetim kaydına yalnızca türleri girer.
- **Kayıt sayfası:** giriş sayfasıyla aynı açık görünüme geçti; formun yanında kayıttan sonraki üç adım yazar. Telefonda üst çubuk yana taşmaz.
- **Şifremi unuttum, şifre sıfırlama, e-posta doğrulama ve paylaşılan rapor sayfaları:** eski koyu kart yerine giriş sayfasının açık görünümüne geçti.

### Düzeltilenler
- Otomatik atamada, vaka kendisine bildirilen uzmanda kalır ve yanıt süresi analiz biter bitmez işler. Önceden atama, bir sonraki taramaya kadar (en çok bir dakika) kaydedilmiyor ve vaka başka bir uzmana geçebiliyordu.
- Uzmanın geri çevirdiği vaka yeniden incelemeye dönünce yanıt süresi baştan başlar; vaka artık döndüğü anda "gecikti" görünmez. Raporun ilk onay süresi istatistiklerde aynı kalır; ilk onaydan önce uzmanın taslağı yapay zekâya yeniden yazdırması süreyi baştan başlatmaz.
- Klinik tarafından geri çekilen vakada yanıt süresi durur ve bu vakaya artık uzman atanamaz.
- **Taraf, seviye ve boyut kontrolleri daha çok yazımı tanır:** "solundan", "sağlı sollu", "Th13-L1", "L4'te", "4. lomber vertebra", "12 milimetrelik", "12-14 mm" artık okunur; aralığın iki ucu da bulgularla karşılaştırılır; cümle başındaki ölçü liste numarası sanılıp silinmez. Çekim yönü ("sağ lateral grafide"), orta hattın kaydığı yön ("sola kaymış") ve "T1-T2 ağırlıklı" çelişki sayılmaz. Bekleyen vakaların model çelişkileri açılışta yeni kuralla yeniden sayılır.
- **Kaynak alıntısı hasta sanılmaz:** yalnızca bir kaynağa atıf yapan cümle ("yaşlı kedilerde en sık…" [S1]) köpek vakasında tür çelişkisi sayılmaz; bulguya atıf yapan cümleler kontrol edilmeye devam eder.
- **Sol ve sağ yer adında da yakalanır:** bir model "Sol frontal lob", diğeri "Sağ frontal lob" yazınca Modeller sekmesinde iki ayrı satır yerine tek "Olası çelişki" satırı çıkar; iş listesindeki çelişki sayısı da bunu sayar. Tarafı yazmayan bulgu sol ile sağı birleştirmez; bulgu türü farklıysa satırlar ayrı kalır. Karar bekleyen vakaların çelişki sayısı sunucunun bir sonraki açılışında yeni kurala göre yeniden sayılır; onaylı vakalar değişmez.
- **Çoklu model, küçük düzeltmeler:** "Modeller nerede yanılıyor?" yalnızca kaçırılan bulgusu olan bir yerde "0 kararda 0 yanlış" yazmaz; vakanın üstündeki özet bu tür çekimi okumayan modeli ayrıca söyler (yanıt vermeyen sayılmaz); iş listesindeki çelişki sayısı, çelişki işaretinden önce kaydedilmiş satırlarda da hesaplanır.
- **Hasta ve DICOM görüntüleme güvenilirliği:** hasta değiştirilirken eski form ve yanıtlar temizlenir; DICOM kimliği eklenirken güncel kayıt korunur. Vaka görüntüleyicisi sunucu sonucunu esas alır, yalnızca eksik seri dosyalarını indirir ve geçici hatalarda görüntü durumunu açıkça belirtir. Vaka/uzman sayfalaması ve eski vaka eşleştirme önizlemesinde yeniden deneme düzeltilir.
- **Tetkik karşılaştırması:** tetkik çifti değiştiğinde geçici ölçümler ve eşitleme sıfırlanır, kayıtlı ölçümler yalnızca ait oldukları vakada gösterilir. Ağ hatasında yeniden deneme sunulur, çok kareli DICOM yüklemelerinin ilerlemesi dosya sayısına göre hesaplanır ve tekrar indirme engellenir (#440, #444–446).
- **Mesaj ve takip listesi:** yalnızca güncel alıcı aramasının sonuçları seçilebilir; takip listesi yüklenemezse hata ve yeniden deneme görünür (#441–442).
- **Hasta ve tetkik tarihleri:** geçersiz DICOM çekim tarihi otomatik olarak başka bir güne dönüştürülmez; sıralama ve görünümde vaka oluşturma tarihi kullanılır, ham etiket korunur. Gelecek doğum tarihleri kabul edilmez; aynı gün ve sonraki tetkik etiketleri tutarlıdır. Kontrol planından önce çekildiği kesin olarak bilinen tetkikler planı kapatmaz; aynı gün veya tarihi bilinmeyen tetkiklerde mevcut kayıt tarihi kuralı korunur (#443, #448).
- **Yeni vaka:** DICOM seçimi değişince artık geçerli olmayan otomatik hasta bilgileri geri alınır; hasta adımına dönüldüğünde yeni dosyalardan doldurma yapılabilir, manuel bilgiler korunur (#447).
- **Vaka içindeki sorular yüklenemezse söylenir:** bağlantı hatasında kutu artık hiç soru yokmuş gibi görünmez; "Yeniden dene" sunar ve gösterdiği soruları silmez.
- **Radyolog istatistikleri:** vaka başka bir radyoloğa atanınca geçmiş onay artık ona geçmez. Onay, raporu ilk onaylayanda kalır; açık iş yükü güncel atamayı izler.
- **Rapor sürümlerini karşılaştırma:** Geçmiş sekmesinde metinler her zaman başlıkta yazan sürümlere aittir. Onaylı rapordaki “Ne değişti?” ekrandaki sürümü bir öncekiyle karşılaştırır; yüklenemezse yeniden denenebilir.
- **Taslakta Türkçe anatomi adları:** modelin BÜYÜK HARFLE ya da farklı Unicode biçiminde yazdığı yer adı da sözlükte bulunur.
- **İngilizce arayüzde Türkçe kalan yerler:** DICOM yükleme, rapor düzenleyici, rapor görselleri, seri listesi, görüntüleyici, bilgi tabanı ve sistem durumu ekranları, vaka geçmişi ve başarısız analiz açıklamaları artık seçilen dile uyar; Türkçe görünüm değişmez (#44).
- **Giriş daha hafif:** tarayıcı artık girişte bütün vakaları (en fazla 5 000) indirmez; yalnızca açılan vakaları tutar. Listeler, sayılar ve paneller zaten sunucudan geliyor; büyük klinikte giriş ve sayfa geçişleri hızlanır.
- **Veteriner paneli tüm vakaları sayar:** aşamalar, bekleyen işler, haftalık grafik, tür dağılımı ve son vakalar artık sunucuda, kliniğin bütün vakaları üzerinden hesaplanır; tarayıcıdaki vaka kopyası 5 000'de durduğunda sayılar eksik kalmaz. Panel yüklenemezse bunu söyler ve yeniden denemeyi önerir.
- **PACS ayar kartı:** kartın içindeki yazılar kenara yapışıyordu.
- **Kendi onay pencerelerimiz:** ekipten çıkarma, 2FA sıfırlama, PACS anahtarı ve benzeri adımlar artık tarayıcının gri kutusuyla değil, düğmesinde ne olacağı yazan kendi penceremizle sorulur.
- **Rapor yazarken güvenlik:** taslak kendi kendine kaydedilir, vaka değişince ya da sayfadan çıkınca kaydedilmemiş metin saklanır, sekme kapatılırken sorar. "AI taslağına dön" artık kayıttan sonra da AI'nın asıl metnine döner. Onay penceresi, rapor AI taslağıyla aynıysa ya da hiç görüntü açılmadıysa bunu söyler ve "Gördüm" onayı ister.
- **Bölge belirsizse sorulur:** DICOM bilgisinden bölge (veya modalite) anlaşılamadığında yeni vaka ekranı "Lütfen bölge seçin" der ve seçim yapılmadan analiz başlamaz; önceden analiz teknik, İngilizce bir hatayla dururdu. Öneri açılmadan gönderilirse işleme ekranı aynı açıklamayı seçili dilde gösterir. Bir görüntü için elle seçilen bölge, sonradan seçilen başka görüntülere taşınmaz.
- **PDF raporunda işaretin sahibi:** radyoloğun çizdiği işaretin altında artık "AI-suspected region" değil, radyoloğun işareti olduğu yazar; yapay zekâ işaretinde radyoloğun kabul ettiği belirtilir. Reddedilen işaret onaydan sonra da rapora eklenemez. Görsel açıklaması bulgunun yerini yazar; iç kod ya da modelin kendi cümlesi girmez. Görseldeki yazı Türkçe harfleri doğru gösterir ve kenardan taşmaz; onaylayanın e-postası yerine adı yazar. Daha önce onaylanmış raporların görsel açıklamaları değişmez.
- **Süslü parantezli yazılar:** hasta sayfasındaki sahip sayısı ve test raporundaki bir etiket, sayıyı süslü parantez içinde gösteriyordu.
- **Yarım kalan mesaj:** vakaya ya da başka bir konuşmaya bakınca yazılmakta olan mesaj siliniyordu; artık dönünce yerinde duruyor. Yalnızca açık sayfanın belleğinde tutulur.
- **Telefonda vakaya geçiş:** bir konuşmadan ilgili vakaya giden bağlantı telefonda görünmüyordu; artık görünüyor.
- **Kaynak araması:** bilgi tabanı araması, en uygun kaynaklardan birini nadiren atlayabiliyordu; artık bütün kaynaklar tek tek karşılaştırılır.
- **Görüntü üzerindeki kesit okları:** ok tuşuna basmak artık ölçümü silmez ve kalp skoru ya da omurilik ölçümüne fazladan nokta eklemez.
- PACS'tan bir çalışmanın yeni parçası, veteriner o çalışmayı onaylarken ya da listeden kaldırırken gelirse artık
  kaybolmaz; onay ve kaldırma da geri alınmaz. Aynı anda iki kez onaylanan çalışma tek vaka olur.
- Vakası açılmış bir çalışmanın ikinci ve sonraki geç parçalarında da "bu çalışmanın vakası var" uyarısı görünür.

## [0.2.0] - 2026-12-06

İlk etiketlenen sürüm. 21 Ekim 2026'dan bu yana birleşen ~150 PR'ın özeti.

### Eklenenler
- **Vaka akışı:** DICOM yükleme (gerçek ilerleme, 96 dosyadan büyük seriler, seri ağacı, hasta uyuşmazlık uyarısı),
  modalite/bölge sınıflandırması ve onayı, vaka sayfası, radyolog okuma odası.
- **Sınıflandırma:** Kliniğin aynı başlıklı çalışmalar için tekrarlanan düzeltmeleri sonraki yüklemede öneri olarak gelir.
- **Görüntü analizi:** Yerel PyTorch/MONAI modelleri ve genel amaçlı VLM adaptörü. Piksel analizi açıkça izin verilince çalışır.
  Yakılmış metin içeren kareler dış servislere gönderilmez.
- **Rapor taslağı:** Gerçek LLM sağlayıcıları (Gemini, Anthropic, OpenAI uyumlu, Ollama). Her iddia [F#]/[S#] atfıyla,
  hakem kontrolü, revizyon dersleri, omurga MR için radyolog düzeyinde rapor ve seviye haritası, PDF.
- **Bilgi bankası (RAG):** bge-m3 embedding, ChromaDB/pgvector, CT/MR atlası, kaynak kartları. Kaynaklar ilgili bulguya bağlanır.
- **Uzman geri bildirimi:** Bulgu bazında radyolog kararları, görüntü etiketlerinin eğitim verisine dönüşmesi, geri bildirim dışa aktarımı.
- **Hayvan sahibi:** Sade dilde, veteriner onaylı özet.
- **Hesap ve güvenlik:** Kayıt, e-posta doğrulama, şifre sıfırlama, scrypt şifreleme, iki adımlı giriş (TOTP),
  güvenlik/audit log ekranı, KVKK maskeleme, klinik bazlı ayrım, istek boyutu sınırı.
- **Klinik yönetimi:** Ekip yönetimi, hatırlatmalar, panel özetleri.
- **Ölçüm:** Klinik metrik motoru, RAG ve LLM değerlendirme setleri, model çağrılarının token/süre/maliyet kaydı.
- **Depo düzeni:** Değişiklik geçmişi, Dependabot, PR ve hata bildirimi şablonları, güvenlik politikası.
- **Geliştirme:** `docker compose up` ile tek komutla çalıştırma, PostgreSQL + Alembic, Playwright E2E, CI.

### Bilinen sınırlar
- Hiçbir model veteriner verisiyle klinik olarak doğrulanmadı; klinik üretim kullanımı yoktur.
  Ayrıntı: [docs/HEDEF_MIMARI_GAP_ISSUE_LISTESI.md](docs/HEDEF_MIMARI_GAP_ISSUE_LISTESI.md).

[Yayımlanmadı]: https://github.com/alperen585858/vetmind-ai/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/alperen585858/vetmind-ai/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/alperen585858/vetmind-ai/releases/tag/v0.2.0
