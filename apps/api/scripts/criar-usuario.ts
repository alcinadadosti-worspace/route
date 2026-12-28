import { initializeApp, cert, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import type { Papel } from '@rota/shared';
import { claimsDaConta } from '../src/auth/acesso.js';

/**
 * Criação de usuários com papel (RF-27) — contas criadas apenas pelo Admin,
 * sem autocadastro (seção 2). O papel vira custom claim (fonte da verdade
 * para as security rules) e é espelhado em usuarios/{uid} para listagens.
 *
 * Uso:
 *   FIREBASE_SERVICE_ACCOUNT=... (ou GOOGLE_APPLICATION_CREDENTIALS=caminho.json)
 *   npm run criar-usuario -w @rota/api -- <email> <senha> <papel> [nome]
 *
 * papel: admin | operador | motorista
 * senha: "-" não mexe na senha. Conta NOVA com "-" nasce sem senha: a pessoa a
 *   define pelo e-mail de redefinição (console do Firebase > Authentication).
 * --cd=penedo | --cd=palmeira | --cd=geral: o CD da conta. A do escritório passa
 *   a ver SÓ ele; `geral` tira a restrição. Sem a opção, fica como estava.
 */

const argumentos = process.argv.slice(2);
const opcaoCd = argumentos.find((a) => a.startsWith('--cd='))?.slice('--cd='.length);
const desconhecida = argumentos.find((a) => a.startsWith('--') && !a.startsWith('--cd='));
const [email, senha, papel, nome] = argumentos.filter((a) => !a.startsWith('--'));

const PAPEIS: Papel[] = ['admin', 'operador', 'motorista'];

if (!email || !senha || !PAPEIS.includes(papel as Papel) || desconhecida || opcaoCd === '') {
  console.error('Uso: criar-usuario <email> <senha|-> <admin|operador|motorista> [nome] [--cd=penedo|palmeira|geral]');
  process.exit(1);
}

const conteudo = process.env.FIREBASE_SERVICE_ACCOUNT;
if (!conteudo && !process.env.GOOGLE_APPLICATION_CREDENTIALS) {
  console.error('Defina FIREBASE_SERVICE_ACCOUNT ou GOOGLE_APPLICATION_CREDENTIALS.');
  process.exit(1);
}

const app = initializeApp({
  credential: conteudo ? cert(JSON.parse(conteudo)) : applicationDefault(),
});
const auth = getAuth(app);
const db = getFirestore(app);

// Conferido ANTES de mexer na conta: um CD digitado errado deixaria a pessoa
// com o painel vazio, sem erro nenhum que dissesse por quê.
const cd = opcaoCd === undefined ? undefined : opcaoCd === 'geral' ? null : opcaoCd;
if (cd) {
  const cds = Object.keys((await db.collection('config').doc('cds').get()).data() ?? {});
  if (!cds.includes(cd)) {
    console.error(`CD '${cd}' não cadastrado. Existem: ${cds.join(', ')} (ou geral).`);
    process.exit(1);
  }
}
const trocaSenha = senha !== '-';

// Reexecutado para TROCAR A SENHA (é o uso real): antes ele regravava o nome
// com o e-mail quando o nome não vinha, reativava quem tinha sido desativado e
// trocava o papel sem derrubar os tokens (o papel antigo valia por até 1 h). E
// qualquer erro do updateUser (senha curta) caía no catch do "não existe" e
// morria com "email already exists", que não diz nada.
const existente = await auth.getUserByEmail(email).catch((erro: { code?: string }) => {
  if (erro?.code === 'auth/user-not-found') return null;
  throw erro;
});

let uid: string;
if (existente) {
  uid = existente.uid;
  if (trocaSenha) await auth.updateUser(uid, { password: senha });
  console.log(`Usuário já existia (${uid}) — senha ${trocaSenha ? 'atualizada' : 'mantida'}.`);
} else {
  const novo = await auth.createUser({ email, ...(trocaSenha ? { password: senha } : {}), displayName: nome ?? email });
  uid = novo.uid;
  console.log(`Usuário criado: ${uid}`);
}

const anteriores = existente?.customClaims;
const claims = claimsDaConta(anteriores, papel!, cd);
await auth.setCustomUserClaims(uid, claims);
const rotulo = (c?: Record<string, unknown>) => `${c?.papel ?? 'nenhum'}/${c?.cd ?? 'geral'}`;
// O CD também: sem encerrar as sessões, quem perdeu o acesso ao outro CD
// seguiria vendo os dois com o token que já tem.
if (existente && rotulo(anteriores) !== rotulo(claims)) {
  await auth.revokeRefreshTokens(uid);
  console.log(`Acesso mudou (${rotulo(anteriores)} → ${rotulo(claims)}): sessões abertas encerradas.`);
}

const docUsuario = db.collection('usuarios').doc(uid);
const atual = (await docUsuario.get()).data();
await docUsuario.set(
  {
    papel,
    ...(cd !== undefined ? { cdId: cd } : {}),
    ...(nome ? { nome } : atual?.nome ? {} : { nome: email }),
    ...(atual ? {} : { ativo: true }),
  },
  { merge: true },
);
if (atual?.ativo === false) console.log('⚠ A conta continua DESATIVADA em usuarios/ — o script não reativa.');

console.log(`Papel '${papel}' aplicado (custom claim + usuarios/${uid}).`);
if (papel !== 'motorista') console.log(claims.cd ? `Vê SÓ o CD '${claims.cd}'.` : 'Conta GERAL: vê todos os CDs.');
process.exit(0);
