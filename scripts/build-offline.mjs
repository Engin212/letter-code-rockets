import { readFile, writeFile, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const destination = process.argv[2]
  ? resolve(process.argv[2])
  : join(root, 'dist', 'offline', 'Letter-Code-Rockets.html');
const read = path => readFile(path, 'utf8');
const safeScript = code => code.replace(/<\/script/gi, '<\\/script');
const safeStyle = code => code.replace(/<\/style/gi, '<\\/style');
const attr = (tag, name) => tag.match(new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, 'i'))?.[1];
const storageGuard = {
  name: 'letter-code-rockets-offline-storage',
  enforce: 'pre',
  transform(code, id) {
    if (!id.split('?')[0].replaceAll('\\', '/').endsWith('/src/App.jsx')) return;
    const patched = code.replace(/(?<![\w.])(?:window\.)?localStorage\.(getItem|setItem)\s*\(/g, '__lcrOfflineStorage.$1(');
    if (patched === code) return;
    return { code: `const __lcrOfflineStorage = {
      getItem(key) { try { return window.localStorage.getItem(key); } catch { return null; } },
      setItem(key, value) { try { window.localStorage.setItem(key, value); } catch { /* file:// storage may be unavailable */ } }
    };\n${patched}`, map: null };
  }
};

async function main() {
  const [license, favicon] = await Promise.all([
    read(join(root, 'LICENSE')),
    readFile(join(root, 'public', 'favicon.svg')),
  ]);
  process.chdir(root);
  const result = await build({
    root,
    configFile: join(root, 'vite.config.js'),
    base: './',
    plugins: [storageGuard],
    build: {
      write: false,
      emptyOutDir: false,
      copyPublicDir: false,
      sourcemap: false,
      modulePreload: false,
      cssCodeSplit: false,
      assetsInlineLimit: () => true,
      license: true,
      rolldownOptions: { output: { codeSplitting: false } }
    }
  });
  const output = (Array.isArray(result) ? result : [result]).flatMap(x => x.output ?? []);
  const assets = new Map(output.filter(x => x.type === 'asset').map(x => [x.fileName, Buffer.from(x.source).toString('utf8')]));
  const chunks = output.filter(x => x.type === 'chunk');
  if (chunks.length !== 1 || chunks[0].imports.length || chunks[0].dynamicImports.length) throw new Error('Expected one self-contained JavaScript bundle. No HTML written.');
  const chunk = chunks[0];
  let html = assets.get('index.html');
  if (!html) throw new Error('Vite did not produce index.html.');
  const licenseName = [...assets.keys()].find(x => /(^|\/)license\.md$/i.test(x));
  const dependencyLicenses = licenseName && assets.get(licenseName);
  if (!dependencyLicenses?.trim()) throw new Error('Bundled dependency license report missing. No HTML written.');
  const used = new Set(['index.html', licenseName]);
  const assetKey = url => url.replace(/^\.\//, '').replace(/^\//, '');
  let scripts = 0;
  html = html.replace(/<script\b[^>]*\bsrc\s*=\s*["'][^"']+["'][^>]*>\s*<\/script\s*>/gi, tag => {
    const name = assetKey(attr(tag, 'src'));
    if (name !== chunk.fileName) throw new Error('Unexpected script: '+name);
    scripts++;
    return '<script type="module">\n'+safeScript(chunk.code)+'\n</script>';
  });
  if (scripts !== 1) throw new Error('Expected exactly one JavaScript script reference.');
  let styles = 0;
  let icons = 0;
  html = html.replace(/<link\b[^>]*>/gi, tag => {
    const rel = (attr(tag, 'rel') ?? '').toLowerCase();
    const href = attr(tag, 'href');
    if (rel === 'stylesheet') {
      const name = assetKey(href ?? '');
      const css = assets.get(name);
      if (css == null) throw new Error('Missing stylesheet: '+name);
      for (const match of css.matchAll(/\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi)) {
        if (!/^(data:|#)/i.test((match[1] ?? match[2] ?? match[3]).trim())) {
          throw new Error('Unexpected external CSS resource.');
        }
      }
      if (/@import\b/i.test(css)) throw new Error('Unexpected CSS import.');
      used.add(name); styles++;
      return '<style>\n'+safeStyle(css)+'\n</style>';
    }
    if (rel === 'icon') {
      icons++;
      return '<link rel="icon" type="image/svg+xml" href="data:image/svg+xml;base64,'+favicon.toString('base64')+'">';
    }
    throw new Error('Unexpected external link: '+tag);
  });
  if (!styles || !icons) throw new Error('Expected CSS and favicon references.');
  const unused = [...assets.keys()].filter(x => !used.has(x));
  if (unused.length) throw new Error('Unexpected emitted assets: '+unused.join(', '));
  const notices = safeScript(license+'\n\nBundled dependency notices:\n'+dependencyLicenses);
  const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; base-uri 'none'; form-action 'none'";
  const charsetTag = /<meta\s+charset\s*=\s*["']utf-8["']\s*\/?>/i;
  if (!charsetTag.test(html)) throw new Error('Expected an early UTF-8 charset declaration.');
  html = html.replace(charsetTag, tag => `${tag}\n    <meta http-equiv="Content-Security-Policy" content="${policy}">`);
  html = html.replace('</head>', () => `<script type="text/plain" id="open-source-licenses">\n${notices}\n</script>\n</head>`);
  await mkdir(dirname(destination), { recursive: true });
  const tempDirectory = await mkdtemp(join(dirname(destination), '.offline-build-'));
  const tempFile = join(tempDirectory, 'Letter-Code-Rockets.html');
  try {
    await writeFile(tempFile, html, 'utf8');
    await rename(tempFile, destination);
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
  console.log(`Offline build created at ${destination} (${Buffer.byteLength(html)} bytes)`);
}
main().catch(error => {
  console.error('Offline build failed:', error.message);
  process.exitCode = 1;
});
