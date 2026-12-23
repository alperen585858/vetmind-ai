# Voksel tabanlı lezyon işaretleme

Uzman, MR ya da BT serisinde bir lezyonu kesit kesit boyar. Sonuç, lezyona ait voksellerin seri
düzeyinde maskesidir. Röntgen tek düzlemdir; orada mevcut 2B ölçümler kullanılır.

## Ne saklanır

`CaseRecord.lesion_masks` (`backend/app/schemas/lesion_mask.py`). Her lezyon tek bir seriye aittir ve
kesit başına (SOP UID + kare) şunu tutar: satır ve sütun sayısı ile `runs`, yani satır satır okunan
kesitte `başlangıç, uzunluk` çiftleri. Görüntü yeniden örneklenmez.

Neden vaka kaydının içinde: klinik kapsamı, onay kilidi, eşzamanlı yazma kontrolü, silme ve yedek
vaka kaydı için zaten var. 0,3 mm aralıklı BT'de 6 cm'lik sentetik bir lezyon yaklaşık 100 KB tutar;
vaka başına en çok 20 lezyon ve 120.000 sayı saklanır. Maskeler vaka yanıtlarına konmaz, yalnız
`/cases/{id}/lesion-masks` ile okunur. Bu sınırlar dar gelirse ayrı tablo yeniden değerlendirilir.

## Hacim

`backend/app/imaging/voxel_geometry.py`, her okumada DICOM etiketlerinden hesaplar:
voksel sayısı × satır aralığı × sütun aralığı × kesit aralığı. Kesit aralığı, kesit konumlarının
kesit düzlemine dik yöndeki farkıdır; `SliceThickness` kullanılmaz. Aynı serideki yan yana ikinci bir kesit grubu hesaba katılmaz. İstemciden ölçü ya da hacim alınmaz.

Şu durumlarda hacim yoktur ve `volume_problem` nedeni söyler:

| Kod | Anlamı |
|-----|--------|
| `missing_geometry` | Aralık, konum ya da yön etiketi eksik veya geçersiz |
| `multi_frame` | Çok kareli dosya; karelerin konumu okunmuyor |
| `mixed_geometry` | Boyanan kesitlerin boyutu, aralığı ya da yönü farklı |
| `repeated_position` | Aynı konumdaki iki kesit boyanmış |
| `single_slice` | Seride tek konum var |
| `skipped_slice` | Boyanan kesitlerin arasında boyanmamış kesit var |
| `irregular_spacing` | Lezyonun içinde ya da hemen yanında aralık düzensiz (eksik dosya) |

Sınır: seriden düzenli aralıkla kesit çıkarılmışsa (örneğin her ikinci dosya) bu fark edilemez;
hacim, yüklenen kesitlerin aralığıyla hesaplanır.

## Kurallar

- Yalnızca radyologlar görür; bir lezyonu yalnızca boyayan değiştirir. Rapor onaylanınca hepsi kilitlenir.
- Lezyon ve hacmi uzmanın çalışma notudur; rapora kendiliğinden yazılmaz.
- `revision`, iki sekmede yapılan değişikliğin birbirini ezmesini önler: ikinci kayıt reddedilir, yeniden kaydedilirse ayrı bir lezyon olur.
- Kaydedilmemiş boyama aynı sekmede vakaya dönünce yerindedir. Sekme kapanırken (hangi vakada olursa olsun) ve onay penceresinde uyarılır. Rapor bu arada onaylanırsa vaka kilitlenir; kaydedilmemiş boyama artık kaydedilemez ve vaka yenilenince ayrıca uyarı verilmeden silinir.

## Sonraki adımlar (ayrı kararlar)

- Lezyonu aynı çalışmanın başka serisinde göstermek: `SlicePlane.to_patient` pikseli hasta koordinatına
  (mm) çevirir. Serilerin aynı `FrameOfReferenceUID` değerini taşıdığı da kontrol edilmelidir; bu etiket henüz saklanmıyor.
- DICOM SEG / NIfTI dışa aktarımı: `runs` kayıpsız çevrilir. SEG, dosyanın özgün SOP UID değerini ister;
  çakışan UID'ler yüklemede değiştirildiği için bu değer dosyadan okunmalıdır.
- Yapay zekâ bulgularının 3B gösterimi.
