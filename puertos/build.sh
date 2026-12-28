#!/usr/bin/env bash
# Arma puertos/public con las páginas del portal portuario y los recursos compartidos del sitio.
set -euo pipefail
cd "$(dirname "$0")"
rm -rf public && mkdir -p public/assets
cp web/index.html web/editor.html web/puertos.js web/puertos.css login.html public/
cp ../riesgo/riesgo.css public/
for f in leaflet.js leaflet.css sitio.css logo-meteoia.png favicon-32.png ios-180.png; do cp "../assets/$f" public/assets/; done
printf 'User-agent: *\nDisallow: /\n' > public/robots.txt
echo "puertos/public listo: $(ls public | wc -l) archivos"
