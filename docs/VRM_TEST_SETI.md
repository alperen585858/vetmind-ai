# VRM referans raporlu test seti ve klinik doğruluk değerlendirmesi (#130)

Uzmanların raporladığı gerçek (anonim) vakalar, sistemin ürettiği raporla karşılaştırılır. Bu belge
verinin biçimini, sisteme girmeden önceki kontrolleri ve değerlendirmenin nasıl çalıştırılacağını anlatır.

| Ne | Nerede |
|----|--------|
| Referanslı değerlendirme (GREEN tarzı) | `backend/app/evaluation/reference_eval.py`, `scripts/reference_eval.py` |
| Hakem ↔ uzman uyumu | aynı script, `--mode given` |
| Anonimleştirme kontrolü | `scripts/check_deid.py` (`--summary`: klasör başına tek satır) |
| Anonim kopya üretme | `scripts/deid_scrub.py` |
| Model Performansı sayfası | "Uzman raporuna göre klinik doğruluk" kartı (en yeni `ref-*.json`) |

## 1. Vaka başına gereken veri

- DICOM çalışması + uzman raporu (bulgular ve sonuç bölümü). Varsa yapılandırılmış bulgu listesi
  (bulgu, konum/seviye, ciddiyet).
- Bölge/modalite: sistemin en olgun yolu nöro MR — servikal ve torakolumbar (#49).
- Bulgu içermeyen (normal) vakalar da değerlidir: sistemin bulgu uydurup uydurmadığı ancak böyle ölçülür.
- Hakem uyumu için birkaç vakada uzmanın, sistemin ürettiği bir raporu da notlaması gerekir
  (bkz. §3 `expert_judgement`).
- Vaka sayısı: hakem uyumu ve anlamlı oranlar için 20–30 vaka gerekir; daha az vakayla sonuçlar
  pilot / hata analizi olarak okunur.
- Sistemi geliştirirken bakılan vakalar geliştirme setidir; ölçüm, sonradan eklenen ve hiç bakılmamış
  vakalarla ayrı raporlanır.
- `dicom/anonymize.py` sertifikalı anonimleştirme değildir (TD-12); veri anonim gelmeli, bizim kontrol ikinci kontroldür.

## 2. Anonimleştirme kontrol listesi (veri repoya veya sunucuya girmeden önce)

1. Veri yalnızca yetkili sunucuda / şifreli diskte tutulur. **Git'e girmez:** `backend/eval/vrm/` git'e eklenmez (`.gitignore`).
2. DICOM'lar anonimleştirilmiş olarak gelir (hasta adı, sahip, kurum, hekim, erişim numarası).
3. Teslim klasöründe kontrol çalıştırılır:

   ```bash
   cd backend
   python scripts/check_deid.py /veri/vrm_teslim_1 --json /veri/vrm_teslim_1_deid.json
   ```

   - **Hata** (çıkış kodu 1) varsa veri kullanılmaz, veriyi sağlayana geri bildirilir. Hata türleri: dolu kimlik etiketi
     (`PatientName`, `ResponsiblePerson` = sahip, `InstitutionName`, `AccessionNumber` …),
     `BurnedInAnnotation = YES`, raporda e-posta / telefon / TC kimlik no.
   - **Uyarı** varsa bir kişi bakar: özel (private) DICOM etiketleri, 15 haneli mikroçip benzeri numaralar
     (mikroçip sahibine götürür).
   - Script bulduğu değeri yazdırmaz, yalnızca ilk iki karakterini gösterir.
   - Büyük teslimatta `--summary` her vaka klasörü için tek satır yazar.
   - DICOM'lar anonim gelmediyse ve veri sahibi kendi tarafımızda temizlenmesini kabul ettiyse anonim kopya üretilir
     (orijinallere dokunulmaz; kopya ayrı klasöre, teslim klasörünün dışına yazılır):

     ```bash
     python scripts/deid_scrub.py /veri/vrm_teslim_1 /veri/vrm_anon_1
     ```

     Kimlik etiketleri ve private etiketler silinir, `PatientName` / `PatientID` = `ANON`; yaş, doğum tarihi
     silinmeden önce `PatientAge`'e yazılır. Vaka klasörleri `vaka_01`, `vaka_02` … olur; kod eşlemesi
     (`vaka_kodlari.json`) kopyaya değil teslim klasörüne yazılır. Yalnız DICOM kopyalanır: raporlar (PDF)
     "kopyalanmadı" diye listelenir ve elle temizlenir. Betik sonunda kopyayı `check_deid` ile kontrol eder.
4. Görüntülerin üstüne yazılmış metin (burned-in) için birkaç görüntüye gözle bakılır; script bunu yalnızca etiketten anlar.
5. Rapor metinlerinde hasta/sahip adı, klinik adı, tarih elle de taranır.
6. Kontrolü kimin, ne zaman yaptığı `deidentified_by` alanına yazılır.

Kontrolden geçmek verinin anonim olduğunu kanıtlamaz; yalnızca gözden kaçanları yakalamak içindir.

## 3. Veri biçimi

Bir set tek bir JSON dosyasıdır (`backend/eval/vrm/<ad>.json`). Örnek: [`backend/eval/reference_eval_set.example.json`](../backend/eval/reference_eval_set.example.json) (sentetik).

```jsonc
{
  "version": 1,
  "name": "vrm-noro-v1",
  "synthetic": false,                        // zorunlu; true ise sonuçlar "sentetik" diye işaretlenir
  "source": "veri kaynağı",
  "deidentified_by": "anonimleştiren + check_deid.py kontrolü (kim, ne zaman)",
  "cases": [
    {
      "id": "vrm-001",                       // kimlik içermeyen, set içinde tekil
      "species": "canine",                   // canine | feline | other
      "breed": "Dachshund", "age_years": 6,
      "modality": "MR",                      // MR | CT | XR | OTHER
      "region": "THORACOLUMBAR",             // BRAIN | CERVICAL | THORAX | THORACOLUMBAR | OTHER
      "clinical_history": "…",
      "findings": [                          // yazar modele verilen sabit bulgular (aşağıya bakın)
        {"code": "TL-DISC-EXTRUSION", "description": "…", "location": "T13-L1, left", "status": "suspected"}
      ],
      "no_findings_returned": false,         // normal vaka için true ve findings: []
      "reference_report": {"findings": "uzman bulgular metni", "impression": "uzman sonuç metni"},
      "used_for_tuning": false,              // istem/şablon yazılırken bu vakaya bakıldıysa true:
                                             // skoru "yalnız test vakaları" GREEN'ine girmez

      // isteğe bağlı — hakem uyumu için:
      "candidate_report": {"findings": "sistemin ürettiği rapor", "impression": "…"},
      "expert_judgement": {
        "matched": 1,                        // iki raporda ortak bulgu sayısı
        "significant": {"wrong_location": 1},// klinik olarak önemli hatalar, türüne göre sayı
        "minor": {}                          // önemsiz hatalar
      }
    }
  ]
}
```

**`findings` nereden gelir?** Görüntü modeli henüz gerçek bulgu üretmiyor (#99 eğitimi GPU sunucusunu bekliyor).
Bu yüzden ilk değerlendirmede bulgular uzman raporundan çıkarılır ve yazar modele sabit girdi olarak verilir
(mevcut `llm_eval.py` ile aynı yöntem). Bu ölçüm **rapor yazma katmanının** doğruluğudur; görüntüden
bulgu çıkarma ayrıca (#99, SPIDER) ölçülür. İki sonuç ayrı raporlanır.

**Hata türleri** (GREEN, Ostmeier vd. 2024'ten uyarlandı):

| Tür | Anlamı |
|-----|--------|
| `false_finding` | Üretilen raporda, uzman raporunda olmayan bulgu (uydurma) |
| `missed_finding` | Uzman raporundaki bulgu üretilen raporda yok |
| `wrong_location` | Aynı bulgu, farklı konum / taraf / vertebra seviyesi |
| `wrong_severity` | Aynı bulgu, farklı ciddiyet / yaygınlık / kesinlik ("şüpheli" → "kesin") |

Her hata **ciddi** (tanıyı, tedaviyi veya aciliyeti değiştirebilir) ya da **küçük** olarak işaretlenir.

## 4. Çalıştırma

```bash
cd backend

# 1) Yazar model raporu üretir, (daha güçlü) hakem model uzman raporuyla karşılaştırır
python scripts/reference_eval.py --set eval/vrm/vrm_noro_v1.json \
    --provider ollama --models llama3.2:3b,qwen2.5:7b --judge-model qwen2.5:14b

# 2) Hakem doğruluğu: dosyadaki candidate_report'ları notlar, uzman notlarıyla karşılaştırır
python scripts/reference_eval.py --set eval/vrm/vrm_noro_v1.json --mode given \
    --provider ollama --judge-model qwen2.5:14b

# Önce boru hattını denemek için (sonuç klinik değildir):
python scripts/reference_eval.py --set eval/reference_eval_set.example.json --provider ollama
```

**Uçtan uca (uygulamanın kendi raporu).** Yukarıdaki 1. yol yazar modele sabit bulgu verir, yani yalnızca
rapor yazma katmanını ölçer. Uygulamanın tamamını — DICOM yükleme, seri seçimi, VLM ile görüntü okuma, RAG,
rapor taslağı — ölçmek için vakaya `study_dir` (anonim DICOM klasörü) yazılır ve vaka çalışan uygulamadan geçirilir:

```bash
# Uygulama demo modunda, denenecek modellerle açık olmalı (ör. Docker + kök .env'de VETMIND_LLM_* / VETMIND_VLM_*)
python scripts/run_reference_cases.py --set eval/vrm/vrm_dev_v1.json --data-root /veri/vrm_anon_1
# → eval/vrm/vrm_dev_v1.app.json (taslaklar candidate_report olarak) + .app-runs.json (süre, hata, okuma kaydı)
python scripts/reference_eval.py --set eval/vrm/vrm_dev_v1.app.json --mode given \
    --provider ollama --judge-model qwen3.5:9b --out eval/vrm/runs
```

**Hata okumada mı, taslakta mı?** `run_reference_cases.py`, taslağın yazıldığı bulguları da sete koyar
(`candidate_findings`: bulgular ve okumanın bölge bölge kontrol listesi; taslak ikisini de görür). `reference_eval.py --mode given` puanlamadan sonra hakeme ayrı bir soru sorar: her uydurma
ya da atlanan bulgu için, okumanın listesinde aynı anormalliği hangi sözler bildiriyor? Hakem sözleri alıntılar,
alıntının listede geçtiğini kod doğrular. Kaynağı bu yanıttan sabit kurallar belirler:

| Hata | Okumanın listesinde var | Listede yok |
|---|---|---|
| Uydurma bulgu | okuma | yazım |
| Atlanan bulgu | yazım | okuma |

Yanlış konum ve ciddiyette hakeme "hangisi yanlış" diye sorulmaz; küçük yerel hakem bunu ayıramıyor. Hakem yalnızca
aynı bulgunun uzman raporundaki, taslaktaki ve okumanın listesindeki sözlerini kopyalar. Kod sözlerin gerçekten geçtiğini
doğrular ve değerleri karşılaştırır (`backend/app/evaluation/value_source.py`):

| Taslak uzmandan ayrılıyor ve okuma… | Kaynak |
|---|---|
| taslakla aynı yanlış değeri veriyor | okuma |
| uzmanla aynı doğru değeri veriyor | yazım |
| ikisinden de farklı ya da değer okunamıyor | belirsiz |

Karşılaştırılan değerler: sağ / sol, vertebra seviyesi, hafif / orta / şiddetli derece, şüpheli / kesin ifade.
Bir değer ancak hakemin yorumu iki ucu da söylüyorsa karşılaştırılır ("solda değil sağda", "hafif yerine şiddetli");
yorumda tek taraf ya da seviye geçmesi yetmez. Boyut, sayı ve yaygınlık karşılaştırılmaz.
Yanlış lob ya da organ gibi başka konum hataları belirsiz kalır; bunlara elle bakılır.
Yanıt eksikse ya da alıntı metinde yoksa hata "belirsiz" sayılır.

**Aynı yanlış bir kez sayılır.** Hakem bazen yanlış taraf ya da ciddiyetle yazılmış bulguyu ayrıca uydurma veya atlanan
bulgu olarak da listeler. Konum ya da ciddiyet hatası olan her yanıtta hakeme bunların aynı bulgu olup olmadığı sorulur;
aynıysa yalnızca konum / ciddiyet hatası kalır (`repeated_errors.py`). Maddelerden biri taraf ya da seviye söylüyor ve öteki aynısını söylemiyorsa kod birleştirmez:
L4-L5'te atlanan disk, L1-L2'de derecesi yanlış yazılan disk değildir. Yanıt kullanılamıyorsa ikisi de sayılır.
Sayılmayan madde sayısı raporda yazar.

Kaynak tahmini hakem kadar iyidir. Yanıtı elle belirlenmiş 26 soruluk denemede `qwen3.5:9b` 21 doğru, 3 belirsiz,
2 yanlış; `qwen2.5:7b` 15 doğru, 3 belirsiz, 8 yanlış verdi. Kaynak için küçük hakem kullanmayın, payları birkaç hatadan
yorumlamayın. Bu deneme uydurma ve atlanan bulgu sorusu içindir. Tekrar ve değer soruları `qwen3.5:9b` ile uydurma kısa
cümlelerde denendi (2026-12-25): tekrar 24/26 (kalan ikisi iki kez sayılı kaldı, ayrı bir hata silinmedi), değer 21/21 (bir sorunun
beklenen yanıtı denemeden sonra düzeltildi: belirsiz değil yazım);
bunların 14'ü istem son halini aldıktan sonra yazıldı. Sorular depoda değildir.
Gerçek uzun raporlarda doğruluk ölçülmedi.

GREEN, 2026-12-25'ten önceki ölçümlerle doğrudan karşılaştırılmaz: o ölçümlerde aynı yanlış iki kez sayılmış olabilir.
Karşılaştırmak için eski taslaklar yeniden notlanır. "Yazım" bulgulardan sonraki her şeydir: yazar model, düzeltme turu, bilgi bankası, öykü.
Sonuç raporda ve Model Performansı sayfasında hata türü ve vaka bazında görünür. Bulguları bilinmeyen vaka
tabloya girmez; `generate` modunda görüntü okunmadığı için tablo çıkmaz.

Tek bir hatayı kesitine kadar izlemek için `.app-runs.json` kullanılır: `citation_map` taslaktaki `[F1]` gibi
etiketleri `findings` listesindeki bulguya, `readings[].reading_trace` ise bulguyu (`output_index`:
`readings[].findings` içindeki sırası) kesitine bağlar. Birden çok model çalıştıysa kimliğin sonuna `--model`
eklenmiş olabilir. Kesit hiçbir grupta yoksa model onu görmemiştir. Günlük bulgu metni içerir, repoya konmaz.

**Tekrarlı çalıştırma.** Küçük modellerde aynı vaka bir çalıştırmada 0,6, bir sonrakinde 0,3 alabilir; tek
çalıştırmanın skoru tek başına yorumlanmaz. `--repeat N` her vakayı N kez çalıştırır ve rapora
"Tekrar tutarlılığı" bölümü (vaka başına ortalama ± SD, en düşük/en yüksek) ekler:

```bash
# Uygulama tekrarları → vrm_dev_v1.app.1.json … app.3.json, sonra hepsi birlikte notlanır
python scripts/run_reference_cases.py --set eval/vrm/vrm_dev_v1.json --data-root /veri/vrm_anon_1 --repeat 3
python scripts/reference_eval.py --set 'eval/vrm/vrm_dev_v1.app.*.json' --mode given \
    --provider ollama --judge-model qwen3.5:9b --out eval/vrm/runs
# Hakemin kendi oynaklığı: her aday rapor 3 kez notlanır (vaka skoru = ortanca notlama)
python scripts/reference_eval.py --set 'eval/vrm/vrm_dev_v1.app.*.json' --mode given --judge-repeats 3 …
# İkinci hakem: aynı raporları başka bir model de notlar, iki hakemin uyumu raporlanır
python scripts/reference_eval.py --set 'eval/vrm/vrm_dev_v1.app.*.json' --mode given \
    --provider ollama --judge-model qwen3.5:9b --second-judge-model qwen2.5:7b --out eval/vrm/runs
# Yazar modelin oynaklığı (generate modu): model başına 3 çalıştırma
python scripts/reference_eval.py --set eval/vrm/vrm_neuro_v1.json --repeat 3 --provider ollama --models qwen3.5:9b
```

Gerçek vaka sonuçları `--out eval/vrm/runs` ile git dışında tutulur; Model Performansı sayfası en yeni
`ref-*.json`'u hem `eval/results` hem `eval/vrm/runs` içinden okur. `eval/vrm` Docker imajına da girmez.
Ollama'da düşünen modeller (Qwen3.5 …) için `VETMIND_LLM_REASONING_EFFORT` varsayılan olarak `none`'dır;
açılırsa görüntü grubu başına süre 4–5 katına çıkar ve rapor çağrısı boş dönebilir.

**KVKK:** gerçek VRM vakalarıyla yalnızca yerel modeller (okul sunucusunda Ollama / vLLM) kullanılır. Uygulama bunu artık kendisi denetler: okul sunucusunun adresi `VETMIND_TRUSTED_MODEL_ORIGINS` ile verilmeli, Ollama `OLLAMA_NO_CLOUD=1` ile açılmalı ve modeller önceden indirilmiş olmalı; gerçek vakada `VETMIND_LOCAL_MODELS_ONLY=1` önerilir (README §4.4, "Yerel model doğrulaması").
Gemini, Claude, OpenAI gibi dış API'lere vaka metni göndermek, veri sahibi açıkça izin vermedikçe yasaktır.
Bu kural hem yazar hem hakem model için geçerlidir; script, gerçek sette `gemini` / `anthropic` sağlayıcısını `--allow-external` verilmeden çalıştırmaz. Sentetik örnek set her sağlayıcıyla çalıştırılabilir.

Bir vaka hata yüzünden notlanamazsa ortalamaya girmez; betik bu vakaları yazar ve 1 koduyla biter. O vakaları
`--cases` ile yeniden çalıştırın.

Çıktı: `eval/results/ref-<zaman>.md` ve `.json`. Model Performansı sayfası en yeni `ref-*.json`'u gösterir.
JSON'da rapor metinleri yoktur, ancak hakemin kısa açıklamaları rapordan parça içerebilir. API bu alanları
göndermez; dosyayı commit'lemeden önce gözden geçirin.

**Ölçütler**

- **GREEN** = eşleşen / (eşleşen + ciddi hata), vaka başına; set ortalaması ± sapma. İki raporda da bulgu yoksa ve hata da yoksa 1.0.
- **GREEN — yalnız test vakaları**: `used_for_tuning: true` olan vakalar hariç ortalama. Şablon ya da istem
  hazırlanırken bakılan bir vaka bağımsız test değildir (ör. ilk omurga vakası); asıl ölçüm bu satırdır.
- Hakem model varsayılan olarak **sıcaklık 0** ile çalışır (`--judge-temperature`), aynı taslak aynı puanı
  almalı. Yine de küçük bir hakem oynayabilir; `--repeat` ile tekrarların ortalamasına bakın.
- **Hakem tutarlılığı** (`--judge-repeats N`): her aday rapor N kez notlanır, vaka skoru ortanca
  notlamadır. Rapor: aynı rapora verilen GREEN'in vaka içi SD'si, en geniş aralık ve "ciddi hata var/yok"
  kararı değişen vaka oranı (hata türü başına da). `--repeat` ile birlikte kullanılınca tekrar farkı
  ikiye ayrılır: vaka içi SD² = hakem SD² + yazıcı SD² (bağımsız kaynaklar varsayımı). Hakem SD'sinden
  küçük GREEN farkları (ör. iki yazar model ya da iki istem sürümü arasında) hakem gürültüsünden ayırt
  edilemez; daha büyük bir hakem modelin gerekip gerekmediğine bu sayıyla karar verilir.
- **İki hakemin uyumu** (`--second-judge-model`): ikinci model aynı raporları ayrı bir turda notlar. Skorlar birinci
  hakemindir; rapora GREEN farkı (ve yönü), Pearson r (≥3 vaka), "ciddi hata var/yok" uyumu, hata türü başına uyum
  ve Cohen kappa eklenir. Bu ölçü **tutarlılığı** gösterir, doğruluğu değil: iki hakem aynı yanlışta birleşebilir;
  doğruluk için `expert_judgement` gerekir. Aynı ailenin iki modeli (ör. iki Qwen) birbirine benzer hatalar
  yapabilir; mümkünse farklı aileden bir model seçin. İkinci hakem aynı sağlayıcıda çalışır, gerçek vakada yalnızca
  yerel model kuralı onun için de geçerlidir. Hatanın okumadan mı yazımdan mı geldiği yalnızca birinci hakeme sorulur.

  > ⚠️ **Hakemler şu an uyuşmuyor; tek bir GREEN puanını başarı ölçüsü olarak kullanmayın.** İlk küçük ölçümde
  > `qwen3.5:9b` ile `qwen2.5:7b` aynı uzun taslaklara yaklaşık 0,3–0,4 farklı GREEN verdi. Farkın yönü de değişti:
  > hangi taslağın daha iyi olduğunda da anlaşamadılar. Yalnızca "ciddi hata var" kararında birleştiler. Kısa
  > sentetik örneklerde fark yaklaşık 0,1'di. Ölçüm küçük olduğu için sayılar genellenemez. Hangi hakemin haklı
  > olduğunu bu ölçüm söylemez; bunun için bir uzmanın aynı taslakları puanlaması gerekir (`expert_judgement`).
  > Uzun taslakta hakem yanıtı 4096 token sınırında kesilebilir ("cut off"); `VETMIND_LLM_MAX_TOKENS` değerini
  > (ve bağlam penceresini) yükseltip o vakayı yeniden çalıştırın.

- Hata türü başına vaka başına ciddi · küçük hata sayısı; ciddi hata içeren vaka oranı.
- **Hakem ↔ uzman** (`--mode given`): GREEN mutlak farkı ve Pearson r (≥3 vaka), her hata türü için
  "ciddi hata var mı" uyumu ve Cohen kappa, sayı farkı.

## 5. Otomatik düzeltme turu işe yarıyor mu?

Taslak yazıldıktan sonra sistem kendi hatalarını bir kez düzeltmeye çalışır (`docs/LLM_KATMANI.md`, "Otomatik
düzeltme turu"). Bunun gerçekten hatayı azaltıp azaltmadığı ve ne kadar yavaşlattığı ölçülmelidir. **Bu ölçüm
ağırdır** (vaka başına bir ya da iki tam rapor üretimi): GPU'lu makinede ya da okul sunucusunda çalıştırın,
küçük bir dizüstünde çalıştırmayın.

**Gerçek vakalar** (yerel model, aynı seti iki kez; GREEN ve süre karşılaştırılır):

```bash
python scripts/reference_eval.py --set eval/vrm/vrm_noro_v1.json --provider ollama \
    --models qwen3.5:9b --judge-model qwen3.5:9b --repeat 3 --out eval/vrm/runs
python scripts/reference_eval.py --set eval/vrm/vrm_noro_v1.json --provider ollama \
    --models qwen3.5:9b --judge-model qwen3.5:9b --repeat 3 --out eval/vrm/runs --no-auto-revise
```

**Sentetik vakalar + hata tuzakları** (ilk taslak ile son taslak aynı üretimden; tekrarlar arası oynama karışmaz):

```bash
python scripts/auto_revision_check.py --provider ollama --model qwen3.5:9b --context-tokens 16384 --repeat 3
```

Her ölçüm, aynı setteki en yeni önceki ölçümle (`--baseline auto`, varsayılan) yan yana konur: rapor sonuna
"Önceki ölçümle karşılaştırma" tablosu eklenir (daha iyi / daha kötü / aynı). Başka bir dosyayla karşılaştırmak
için `--baseline eval/results/autorev-….json`, kapatmak için `--baseline none`.

Tuzak vakalar `eval/llm_eval_traps.json` dosyasındadır (bası olmayan omurilik sinyali, asimetrik ventrikül,
paraparezi + disk, ölçülü sol frontal kitle). Çıktı `eval/results/autorev-<zaman>.md`: ağırlıklı sorun sayısı ve
skor (ilk → son), düzeltmenin kaç taslakta kullanıldığı, tur çalıştığında süre.

## 6. Onaylı raporlardan altın set

Radyoloğun onayladığı her rapor, sistemin gösterdiği bulgular için yazılmış bir uzman referansıdır. Bunları
§3 biçiminde bir sete dönüştürmek için:

```bash
cd backend
python scripts/gold_set_export.py                 # → eval/vrm/gold-<tarih>.json
python scripts/gold_set_export.py --all-approved  # eğitim işareti olmayan onaylı vakalar da
```

- **Hangi vakalar:** onaylı rapor + "eğitimde kullanılabilir" işareti (`training_opt_in`). Örnek (demo) vakalar ve
  sentetik bulgulu vakalar `--include-synthetic` verilmedikçe girmez; örnek vakayı gerçek model okumuş olsa da.
- **Referans:** onaylı raporun bulgular ve sonuç bölümü. **Bulgular:** sistemin bulguları, radyoloğun tüm
  işaretlerini "yanlış" dediği bulgular hariç.
- **Gizlilik:** hasta / sahip / klinik adı ve iletişim bilgileri vakanın kendi değerleriyle değiştirilir
  (`redact_personal_data`), vaka kimliği geri döndürülemeyen bir koda (`gold-…`) çevrilir, ırk alanında isim
  varsa ırk atılır. Metin sonra `deid_check` ile yeniden taranır; e-posta, telefon, kimlik no gibi bir şey kalan
  vaka sete girmez. Dosya yalnız `eval/vrm/` içine yazılır (git'e girmez). §2'deki gibi bir kez elle okunmalıdır.
- **Ölçüm:** `scripts/reference_eval.py --set eval/vrm/gold-<tarih>.json --provider ollama …` — gerçek veri olduğu
  için bulut sağlayıcılar reddedilir; yerel model veya GPU sunucusu kullanılır.
- Bu set **geliştirme seti değil, ölçüm seti** olarak kalmalı: istem yazarken bakılan vakalar `used_for_tuning: true`
  yapılır (§1).

## 7. Uzman kararlarından gerileme testi

Uzman, Modeller sekmesinde bir bulguya "doğru" ya da "yanlış" der veya kaçırılan bulguyu yazar. Bu kararlar,
yeni bir model sürümünün öncekinden kötü olup olmadığını sınamak için kullanılır (#348).

```bash
cd backend
python scripts/decision_regression.py versions    # veritabanındaki model sürümleri
python scripts/decision_regression.py export      # → eval/vrm/decisions-<tarih>.json
python scripts/decision_regression.py compare --set eval/vrm/decisions-<tarih>.json \
    --baseline "<model>@<eski sürüm>" --candidate "<model>@<yeni sürüm>"
# Yeni model henüz bu vakalarda çalışmadıysa: şimdiki ayarlarla seti okur, vakaları değiştirmez
python scripts/decision_regression.py compare --set … --baseline "<model>@<eski sürüm>" --candidate <model> --run
```

- **Sete giren:** bütün uzmanların aynı kararı verdiği "doğru" (yeniden bulunmalı) ve "yanlış" (bir daha çıkmamalı)
  bulgular, bir de kaçırılanlar. "Kısmen", "değerlendirilemez", geri alınan, uzmanların ayrıldığı ve birbiriyle çelişen
  kararlar girmez; kaç tane olduğu yazılır. Demo vakalarındaki kararlar yalnızca `--include-synthetic` ile girer.
- **Kaçırılan bulgu** serbest metindir. Puanlanması için dosyada `finding_code` alanı elle doldurulur. Yalnızca
  `app/models/finding_ontology.yaml` içindeki kodlar kabul edilir.
- **Eşleştirme:** aynı bulgu ailesi; yazılmışsa taraf ve omur düzeyi de uymalıdır (komşu diskler, ör. C5-C6 ile C6-C7, ayrı sayılır). Konum yazılmamışsa yalnızca aileye bakılır.
- **Bölme** hasta bazındadır: bir hastanın bütün vakaları ya geliştirme ya test bölümündedir. Ayar yaparken test
  bölümüne bakılmaz. Hasta, hasta kaydından, yoksa DICOM hasta numarasından, o da yoksa klinik + addan tanınır; aynı
  hastanın vakaları farklı yollarla tanınıyorsa ayrı bölümlere düşebilir.
- **Sonuç:** `eval/vrm/runs/reg-<zaman>.json` ve Model Performansı sayfası. Önceki sürümün tuttuğu bir noktayı yeni
  sürüm tutmazsa ya da yanıt veremezse "gerileme" yazılır ve komut 3 koduyla biter.
- **Gizlilik:** vaka kimliği, isim, not ve uzman bilgisi yazılmaz; metinler temizlenir ve yeniden taranır. Dosya yalnız
  `eval/vrm/` içine yazılır ve bir kez elle okunmalıdır. `--run` yalnızca bu bilgisayardaki ya da güvenilir
  listedeki modeli çalıştırır; dış model engellenirse sonuç yazılmaz (kod 2).
- **Sınırı:** kararlar önceki modellerin söylediklerinden gelir. Bu yüzden klinik doğruluk ölçümü değildir (bunun için §4, #130);
  hakkında karar olmayan yeni bulgular ayrıca sayılır, yanlış sayılmaz.
