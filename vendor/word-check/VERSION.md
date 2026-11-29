# Local English spelling assets

Built from official npm packages: nspell 2.1.5, is-buffer 2.0.5, dictionary-en 4.0.0, dictionary-en-gb 3.0.0, esbuild 0.25.12.

The browser bundle is generated with esbuild (ES module, minified) from the unmodified nspell sources and is-buffer dependency. US and GB Hunspell dictionaries are unmodified. License notices are included alongside the files.

`en-extra.txt` extends exact English lookup with 51,381 forms derived from the
[`en_US-large` and `en_GB-large` dictionaries in SCOWL 2026.02.25](https://github.com/en-wl/wordlist/releases/tag/rel-2026.02.25).
To generate the list, expand the two dictionaries with the bundled nspell engine.
Normalize the accepted forms with NFKC and straight apostrophes. Keep lowercase
Latin-script forms (including apostrophes and hyphens), omit singular possessives
and forms already accepted by the bundled dictionaries, then deduplicate and sort.
The copyright and license are in `LICENSE-en-extra`.
