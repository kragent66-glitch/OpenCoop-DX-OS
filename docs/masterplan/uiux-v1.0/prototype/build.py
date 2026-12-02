from pathlib import Path
r=Path(__file__).resolve().parent
(r/'index.html').write_text((r/'index.template.html').read_text(encoding='utf-8').replace('/* CSS */',(r/'style.css').read_text(encoding='utf-8')).replace('/* JS */',(r/'app.js').read_text(encoding='utf-8')),encoding='utf-8')
print('Built',r/'index.html')
