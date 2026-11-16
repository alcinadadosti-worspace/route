import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { applicationDefault, cert, type Credential } from 'firebase-admin/app';

/**
 * Publica o firestore.rules e o storage.rules da raiz do repositório via
 * Firebase Rules API — mesmo caminho do `firebase deploy --only rules`, mas
 * usando a service account (sem exigir login interativo do CLI). Regras
 * testáveis no emulador entram no CI na sequência (RNF-06).
 *
 * Falha no Storage não derruba a publicação do Firestore: enquanto o bucket
 * não for provisionado no console, o script apenas avisa.
 *
 * Uso: FIREBASE_SERVICE_ACCOUNT=... (ou GOOGLE_APPLICATION_CREDENTIALS=...)
 *      npm run publicar-rules -w @rota/api -- firestore|storage|tudo
 *
 * O alvo é obrigatório, e o arquivo tem de estar commitado: o script publicava
 * os DOIS arquivos como estavam no disco, e quem quisesse publicar só as rules
 * do Firestore levava junto uma mudança do Storage ainda em edição.
 */

const ALVOS = { firestore: ['firestore'], storage: ['storage'], tudo: ['firestore', 'storage'] } as const;
const alvo = process.argv[2] as keyof typeof ALVOS | undefined;
if (!alvo || !(alvo in ALVOS)) {
  console.error('Uso: publicar-rules <firestore|storage|tudo>');
  process.exit(1);
}
const publicarFirestore = (ALVOS[alvo] as readonly string[]).includes('firestore');
const publicarStorage = (ALVOS[alvo] as readonly string[]).includes('storage');

for (const arquivo of [publicarFirestore && 'firestore.rules', publicarStorage && 'storage.rules']) {
  if (!arquivo) continue;
  const caminho = fileURLToPath(new URL(`../../../${arquivo}`, import.meta.url));
  const pendente = execFileSync('git', ['status', '--porcelain', '--', caminho], { encoding: 'utf8' }).trim();
  if (pendente) {
    console.error(`${arquivo} tem mudança fora de commit — publique só o que está commitado.`);
    process.exit(1);
  }
}

const conteudoSa = process.env.FIREBASE_SERVICE_ACCOUNT;
const caminhoSa = process.env.GOOGLE_APPLICATION_CREDENTIALS;
if (!conteudoSa && !caminhoSa) {
  console.error('Defina FIREBASE_SERVICE_ACCOUNT ou GOOGLE_APPLICATION_CREDENTIALS.');
  process.exit(1);
}

const sa = JSON.parse(conteudoSa ?? (await lerChave(caminhoSa!)));

/**
 * `npm run -w @rota/api` executa com o CWD em apps/api, então um
 * GOOGLE_APPLICATION_CREDENTIALS relativo à raiz do repositório não é
 * encontrado — o mesmo tropeço já corrigido no workflow do mapa. O erro cru do
 * Node ("ENOENT: no such file") não conta essa parte.
 */
async function lerChave(caminho: string): Promise<string> {
  try {
    return await readFile(caminho, 'utf8');
  } catch {
    console.error(
      `Não encontrei a chave em '${caminho}' (procurado a partir de ${process.cwd()}).\n` +
        'Use CAMINHO ABSOLUTO em GOOGLE_APPLICATION_CREDENTIALS: o npm roda este ' +
        'script com o diretório em apps/api, não na raiz do repositório.',
    );
    process.exit(1);
  }
}
const projectId: string = sa.project_id;
const credencial: Credential = conteudoSa ? cert(sa) : applicationDefault();
const token = (await credencial.getAccessToken()).access_token;

const cabecalhos = {
  Authorization: `Bearer ${token}`,
  'Content-Type': 'application/json',
};
const base = `https://firebaserules.googleapis.com/v1/projects/${projectId}`;

/** Cria um ruleset com o arquivo e aponta o release do serviço para ele. */
async function publicar(arquivo: string, servico: string): Promise<boolean> {
  const regras = await readFile(new URL(`../../../${arquivo}`, import.meta.url), 'utf8');

  const respostaRuleset = await fetch(`${base}/rulesets`, {
    method: 'POST',
    headers: cabecalhos,
    body: JSON.stringify({ source: { files: [{ name: arquivo, content: regras }] } }),
  });
  if (!respostaRuleset.ok) {
    console.error(
      `Falha ao criar ruleset de ${arquivo}:`,
      respostaRuleset.status,
      await respostaRuleset.text(),
    );
    return false;
  }
  const ruleset = (await respostaRuleset.json()) as { name: string };
  console.log('Ruleset criado:', ruleset.name);

  const nomeRelease = `projects/${projectId}/releases/${servico}`;
  let respostaRelease = await fetch(`${base}/releases/${servico}`, {
    method: 'PATCH',
    headers: cabecalhos,
    body: JSON.stringify({ release: { name: nomeRelease, rulesetName: ruleset.name } }),
  });
  if (respostaRelease.status === 404) {
    respostaRelease = await fetch(`${base}/releases`, {
      method: 'POST',
      headers: cabecalhos,
      body: JSON.stringify({ name: nomeRelease, rulesetName: ruleset.name }),
    });
  }
  if (!respostaRelease.ok) {
    console.error(
      `Falha no release ${servico}:`,
      respostaRelease.status,
      await respostaRelease.text(),
    );
    return false;
  }

  console.log(`Security rules publicadas para ${servico} ✔`);
  return true;
}

const firestoreOk = publicarFirestore ? await publicar('firestore.rules', 'cloud.firestore') : true;
// O Storage só depois de o Firestore ter dado certo: falhar um e seguir com o
// outro deixava as duas regras desencontradas.
let storageOk = true;
if (publicarStorage && firestoreOk) {
  // As rules do Storage leem o Firestore (`firestore.get`, visivelPara): sem o
  // papel no agente de serviço do Storage, o get falha em produção e o
  // motorista perde todas as fotos. O console e o `firebase deploy` concedem
  // o papel sozinhos; este script não.
  console.warn(
    '⚠ Storage: confira ANTES que service-<número do projeto>@gcp-sa-firebasestorage.iam.gserviceaccount.com ' +
      'tem o papel "Firebase Rules Firestore Service Agent" (IAM do projeto).',
  );
  storageOk = await publicar('storage.rules', `firebase.storage/${projectId}.firebasestorage.app`);
  if (!storageOk) {
    console.warn(
      '⚠ Storage: publique de novo depois de provisionar o bucket no console ' +
        '(Build → Storage → Começar).',
    );
  }
}

process.exit(firestoreOk && storageOk ? 0 : 1);
