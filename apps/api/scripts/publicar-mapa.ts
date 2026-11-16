import { stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { initializeApp, cert, applicationDefault } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import type { MapaOffline } from '@rota/shared';

/**
 * Publica o basemap PMTiles no Storage e registra a versão em config/geral
 * (seção 12, camada 3). Roda no job mensal do GitHub Actions e também
 * localmente. O caminho no Storage é versionado (alagoas-AAAAMMDD.pmtiles):
 * um download em andamento da versão anterior nunca mistura conteúdo com a
 * nova. Arquivos antigos são removidos, preservando o anterior ainda
 * referenciado por aparelhos que não atualizaram.
 *
 * Uso (o caminho é relativo ao CWD do `npm -w`, que é apps/api — passe
 * ABSOLUTO para não depender disso):
 *   FIREBASE_SERVICE_ACCOUNT=... (ou GOOGLE_APPLICATION_CREDENTIALS=caminho.json)
 *   npm run publicar-mapa -w @rota/api -- /caminho/absoluto/arquivo.pmtiles <versao AAAAMMDD>
 */

const argumentos = process.argv.slice(2);
const forcar = argumentos.includes('--forcar');
const [arquivo, versao] = argumentos.filter((a) => a !== '--forcar');

if (!arquivo || !versao || !/^\d{8}$/.test(versao)) {
  console.error('Uso: publicar-mapa <arquivo.pmtiles> <versao AAAAMMDD> [--forcar]');
  process.exit(1);
}

/** Só os arquivos do mapa entram na conta da limpeza — nada mais em `mapas/`. */
const NOME_DO_MAPA = /^mapas\/alagoas-(\d{8})\.pmtiles$/;

const conteudo = process.env.FIREBASE_SERVICE_ACCOUNT;
if (!conteudo && !process.env.GOOGLE_APPLICATION_CREDENTIALS) {
  console.error('Defina FIREBASE_SERVICE_ACCOUNT ou GOOGLE_APPLICATION_CREDENTIALS.');
  process.exit(1);
}

const sa = conteudo ? JSON.parse(conteudo) : null;
const app = initializeApp({
  credential: sa ? cert(sa) : applicationDefault(),
  storageBucket: `${sa?.project_id ?? 'rota-grupo-alcina-maria'}.firebasestorage.app`,
});
const db = getFirestore(app);
const bucket = getStorage(app).bucket();

const destino = `mapas/alagoas-${versao}.pmtiles`;

// Versão MAIS VELHA que a mais nova publicada (ano digitado errado, rollback):
// a limpeza abaixo a apagaria logo depois de a config apontar para ela, e todo
// aparelho passaria a ver "atualização" de um arquivo que não existe — o
// download falhava e aparelho novo ficava sem mapa. Só de propósito.
const [existentes] = await bucket.getFiles({ prefix: 'mapas/' });
const versoes = existentes.map((f) => NOME_DO_MAPA.exec(f.name)?.[1]).filter((v): v is string => Boolean(v));
const maisNova = versoes.sort().at(-1);
if (maisNova && versao < maisNova && !forcar) {
  console.error(
    `A versão ${versao} é mais velha que a publicada ${maisNova}. Confira a data; ` +
      'para voltar a um mapa antigo de propósito, passe --forcar.',
  );
  process.exit(1);
}

const { size } = await stat(arquivo);
console.log(`Enviando ${basename(arquivo)} (${(size / 1e6).toFixed(1)} MB) → ${destino}…`);

await bucket.upload(arquivo, {
  destination: destino,
  resumable: true,
  metadata: { contentType: 'application/octet-stream', cacheControl: 'public, max-age=86400' },
});

const docConfig = db.collection('config').doc('geral');

const mapa: MapaOffline = {
  path: destino,
  versao,
  tamanhoBytes: size,
  atualizadoEm: new Date().toISOString(),
};
await docConfig.set({ mapa }, { merge: true });
console.log(`config/geral.mapa → versão ${versao} (${destino}).`);

// Limpeza: mantém as DUAS versões mais recentes por data (a nova e a
// anterior) — aparelhos que ainda não atualizaram continuam baixando pela
// anterior. Ordenar por nome basta: `alagoas-AAAAMMDD.pmtiles` é cronológico.
// Derivar do próprio Storage (e não da config, que já aponta para a nova)
// deixa a limpeza correta mesmo se o script rodar duas vezes no mesmo dia.
// O `destino` fica SEMPRE: é para ele que a config acabou de apontar.
const [arquivos] = await bucket.getFiles({ prefix: 'mapas/' });
const doMapa = arquivos.filter((f) => NOME_DO_MAPA.test(f.name));
const manter = new Set([
  destino,
  ...doMapa
    .map((f) => f.name)
    .sort()
    .slice(-2),
]);
for (const f of doMapa) {
  if (!manter.has(f.name)) {
    await f.delete();
    console.log(`Removido: ${f.name}`);
  }
}

console.log('Mapa publicado ✔');
process.exit(0);
