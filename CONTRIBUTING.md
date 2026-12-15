# Katkı rehberi

Kurulum ve çalıştırma: [README.md §4](README.md). Bu sayfa bir değişikliği nasıl hazırlayıp PR açacağınızı anlatır.

## Dal ve commit

- `main` dalına doğrudan commit atılmaz. Dal adı: `feat/…`, `fix/…`, `chore/…`, `docs/…`, `ops/…`.
- Commit mesajı [Conventional Commits](https://www.conventionalcommits.org/) biçiminde:
  `fix(rag): link cited sources to findings`. Kapsam (`rag`, `dicom`, `ui`, `auth` …) değişen alanı söyler.
- Bir PR tek bir işi yapar. Büyük işler birbirinden bağımsız PR'lara bölünür.

## PR açmadan önce

Bir kez: `npm run hooks:install` (gizli anahtar ve hasta dosyası commit'ini, `main`'e doğrudan push'u engeller).
Her değişiklikte `npm run verify` hangi kontrollerin gerektiğini değişen dosyalardan seçer; tamamını CI çalıştırır. Ayrıntı: [docs/engineering/SYSTEM.md](docs/engineering/SYSTEM.md). Elle çalıştırmak isterseniz:

Backend (`backend/` içinde):
```bash
ruff check .
python scripts/mypy_gate.py
python -m pytest -q --cov=app --cov-fail-under=85
```

Frontend (repo kökünde):
```bash
npm run typecheck && npm run lint && npm test
```

CI aynı kontrolleri çalıştırır; ayrıca PostgreSQL testleri ve Playwright E2E de çalışır.

### Tip kontrolü (mypy)

Eski kodda bilinen hatalar `backend/mypy-baseline.txt` dosyasında listelidir. CI yalnızca **yeni** hata
eklenirse kırılır. Bilinen bir hatayı düzelttiyseniz `python scripts/mypy_gate.py --update` ile listeyi küçültün;
liste yalnızca küçülmeli.

### Test kapsamı

Backend kapsamı %85'in altına düşerse CI kırılır. Yeni kod testiyle gelir.

## Kontrol listesi

- Kullanıcının göreceği bir değişiklikse `CHANGELOG.md` içinde `[Yayımlanmadı]` altına bir satır.
- Veritabanı şeması değiştiyse Alembic migration (`backend/migrations/versions/`).
- Yeni ortam değişkeni varsa `backend/.env.example` içinde açıklaması.
- Uç, ayar, sayfa veya kurulum değiştiyse ilgili belge aynı PR'da güncellenir. Hangi belge olduğunu `npm run verify` söyler; belge gerekmiyorsa commit mesajına `Docs-impact: none - <neden>` yazılır ([ayrıntı](docs/engineering/SYSTEM.md#documentation-check)).
- Gerçek hasta verisi, DICOM dosyası, `.env` veya anahtar commit edilmez. Yedekler (`backups/`) git'e girmez.

## Sürüm çıkarma

1. `CHANGELOG.md` içinde `[Yayımlanmadı]` başlığını `[X.Y.Z] - YYYY-MM-DD` yapın, altına boş bir `[Yayımlanmadı]` açın.
2. `package.json` ve `backend/app/__init__.py` içindeki sürümü aynı numaraya çekin.
3. Birleştikten sonra `git tag -a vX.Y.Z -m "VetMind X.Y.Z" && git push origin vX.Y.Z`, ardından GitHub'da sürüm notu.

## Güvenlik

Güvenlik açıklarını issue olarak değil, [SECURITY.md](SECURITY.md)'deki yoldan bildirin.
