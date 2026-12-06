# Güvenlik politikası

## Açık bildirme

Bir güvenlik açığı bulduysanız **herkese açık issue açmayın.** GitHub üzerinden gizli bildirim yapın:
[Security → Report a vulnerability](https://github.com/alperen585858/vetmind-ai/security/advisories/new).
Bu bağlantı çalışmıyorsa, açığın ayrıntısını yazmadan yalnızca "güvenlik bildirimi için iletişim" başlıklı bir
issue açın; ekip sizinle gizli bir kanaldan iletişime geçer.

Bildirimde şunlar yardımcı olur: etkilenen sayfa/endpoint, tekrar etme adımları, olası etki.
Gerçek hasta verisi göndermeyin.

İlk yanıtı 3 iş günü içinde vermeyi hedefliyoruz. Düzeltme yayımlanana kadar ayrıntıları paylaşmamanızı rica ederiz.

## Desteklenen sürümler

Yalnızca `main` dalındaki en güncel sürüm güvenlik düzeltmesi alır.

## Projede zaten bulunan önlemler

- Şifreler scrypt ile saklanır; iki adımlı giriş (TOTP) desteklenir.
- Klinikler arası veri ayrımı, istek boyutu sınırı, güvenlik başlıkları (`docker/security-headers.conf`).
- LLM'e giden metinde KVKK maskeleme; yakılmış metin içeren görüntüler dış servislere gönderilmez.
- Bağımlılıklar CI'da `npm audit` / `pip-audit` ile ve haftalık Dependabot ile taranır.
