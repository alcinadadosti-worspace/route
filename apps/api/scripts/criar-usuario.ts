import { initializeApp, cert, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import type { Papel } from '@rota/shared';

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
 */

const [email, senha, papel, nome] = process.argv.slice(2);

const PAPEIS: Papel[] = ['admin', 'operador', 'motorista'];

if (!email || !senha || !PAPEIS.includes(papel as Papel)) {
  console.error('Uso: criar-usuario <email> <senha> <admin|operador|motorista> [nome]');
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
  await auth.updateUser(uid, { password: senha });
  console.log(`Usuário já existia (${uid}) — senha atualizada.`);
} else {
  const novo = await auth.createUser({ email, password: senha, displayName: nome ?? email });
  uid = novo.uid;
  console.log(`Usuário criado: ${uid}`);
}

const papelAnterior = existente?.customClaims?.papel;
await auth.setCustomUserClaims(uid, { papel });
if (existente && papelAnterior !== papel) {
  await auth.revokeRefreshTokens(uid);
  console.log(`Papel mudou (${papelAnterior ?? 'nenhum'} → ${papel}): sessões abertas encerradas.`);
}

const docUsuario = db.collection('usuarios').doc(uid);
const atual = (await docUsuario.get()).data();
await docUsuario.set(
  {
    papel,
    ...(nome ? { nome } : atual?.nome ? {} : { nome: email }),
    ...(atual ? {} : { ativo: true }),
  },
  { merge: true },
);
if (atual?.ativo === false) console.log('⚠ A conta continua DESATIVADA em usuarios/ — o script não reativa.');

console.log(`Papel '${papel}' aplicado (custom claim + usuarios/${uid}).`);
process.exit(0);
