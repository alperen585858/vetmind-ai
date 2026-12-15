## Ne değişti?
<!-- Kısaca: hangi sorun, nasıl çözüldü. İlgili issue varsa: Closes #123 -->

## Nasıl test edildi?
- [ ] Backend testleri (`cd backend && python -m pytest -q`)
- [ ] Frontend (`npm run typecheck && npm run lint && npm test`)
- [ ] Arayüz değiştiyse ekran görüntüsü eklendi

## Kontrol listesi
- [ ] Kullanıcının göreceği bir değişiklikse `CHANGELOG.md` içinde `[Yayımlanmadı]` altına bir satır eklendi
- [ ] `npm run verify` belge kontrolü geçti: etkilenen belge güncellendi ya da commit mesajında `Docs-impact: none - <neden>` var
- [ ] Gerçek hasta verisi, `.env` veya anahtar eklenmedi
- [ ] Veritabanı şeması değiştiyse Alembic migration eklendi
