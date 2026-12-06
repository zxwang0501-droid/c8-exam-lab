#!/bin/sh
# Builds two complete pages from src/:
#   index.html    - for GitHub Pages (with search and share metadata)
#   artifact.html - for the Claude artifact
cd "$(dirname "$0")"
mkdir -p .build
{ cat src/head.html; echo '<script>'; for f in kb i18n bank-a bank-b1 bank-b2 bank-b3 bank-c bank-d bank-e cases-1 cases-2 cases-3 cases-tables tr-a tr-b1 tr-b2 tr-b3 tr-c tr-d tr-e tr-cases1 tr-cases2 tr-cases3 tr-cases-tables tr-kb gen app-core ai app-ui paper-tools app-init; do cat "src/$f.js"; echo; done; echo '</script>'; } \
  | sed '/^<title>Data C8 Exam Lab<\/title>$/d; /^<meta charset="utf-8">$/d' > .build/body.html
head='<!doctype html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width,initial-scale=1">\n'
{ printf "$head"; cat src/seo-head.html; printf '</head>\n<body>\n'; cat .build/body.html; printf '</body>\n</html>\n'; } > index.html
{ printf "$head"; printf '<title>Data C8 Exam Lab</title>\n</head>\n<body>\n'; cat .build/body.html; printf '</body>\n</html>\n'; } > artifact.html
