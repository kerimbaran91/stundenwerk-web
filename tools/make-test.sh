#!/bin/sh
# Test-Version unter …/test/ erzeugen (eigener Speicher "stundenwerk-test", eigene Dropbox-Dateien).
# Aufruf im Projektordner: sh tools/make-test.sh
set -e
rm -rf test
mkdir -p test
cp -r index.html manifest.webmanifest sw.js .nojekyll css js fonts icons vendor test/ 2>/dev/null || cp -r index.html manifest.webmanifest sw.js css js fonts icons vendor test/
sed -i 's/"name": *"[^"]*"/"name": "Stundenwerk Test"/; s/"short_name": *"[^"]*"/"short_name": "SW Test"/' test/manifest.webmanifest
sed -i 's#<title>[^<]*</title>#<title>Stundenwerk TEST</title>#; s#content="Stundenwerk"#content="Stundenwerk Test"#g' test/index.html
echo "Test-Version erzeugt: test/"
