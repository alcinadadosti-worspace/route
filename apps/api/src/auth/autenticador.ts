import { getAuth } from 'firebase-admin/auth';
import { appFirebase } from '../firebase.js';
import { cdDoClaim } from './acesso.js';

/**
 * Autenticação da API (fecha a pendência "API aberta" da seção 13). Os apps
 * já logam com Firebase Auth; a API só precisa VERIFICAR o ID token que eles
 * mandam no header `Authorization: Bearer <token>`. É o único modelo seguro
 * para um cliente de navegador: um token estático no bundle do PWA seria
 * extraível por qualquer um. O papel vem do custom claim (mesma fonte das
 * security rules), então dá para exigir Admin Estoque onde faz sentido.
 */

export interface UsuarioAutenticado {
  uid: string;
  papel: string;
  /** CD a que a conta do escritório é restrita; ausente/null = conta geral. */
  cd?: string | null;
}

export interface Autenticador {
  verificar(token: string): Promise<UsuarioAutenticado | null>;
}

/** Verificador de ID token do Firebase; null sem credenciais (dev/CI → API aberta). */
export function criarAutenticador(): Autenticador | null {
  const app = appFirebase();
  if (!app) return null;
  const auth = getAuth(app);
  return {
    verificar: comMemoria(async (token) => {
      try {
        // `checkRevoked`: sem ele, conta DESATIVADA no Auth (ou com as sessões
        // encerradas pelo criar-usuario ao trocar o papel) seguia passando com
        // o token que já tinha, por até 1 h — o SDK só olha "disabled" assim.
        // Custa uma consulta ao Auth por token novo; a memória abaixo segura.
        const decodificado = await auth.verifyIdToken(token, true);
        const papel = typeof decodificado.papel === 'string' ? decodificado.papel : '';
        const cd = cdDoClaim(decodificado.cd);
        if (cd === undefined) return null;
        return { uid: decodificado.uid, papel, cd };
      } catch {
        return null;
      }
    }),
  };
}

/**
 * Guarda por alguns minutos o token que passou: o painel consulta a API a
 * cada 20 s, e conferir a revogação a cada chamada seria uma ida ao Auth por
 * requisição. A janela de quem foi desativado cai de 1 h para `validadeMs`.
 * Só sucesso fica guardado — token recusado é recusado de novo, de graça.
 */
export function comMemoria(
  verificar: (token: string) => Promise<UsuarioAutenticado | null>,
  validadeMs = 5 * 60_000,
  agora: () => number = Date.now,
): (token: string) => Promise<UsuarioAutenticado | null> {
  const memoria = new Map<string, { usuario: UsuarioAutenticado; ate: number }>();
  return async (token) => {
    const t = agora();
    const guardado = memoria.get(token);
    if (guardado && guardado.ate > t) return guardado.usuario;
    if (guardado) memoria.delete(token);
    const usuario = await verificar(token);
    if (usuario) {
      // Teto de tamanho: um token por usuário por hora não passa disto, e um
      // ataque de tokens válidos não faz a memória crescer sem fim.
      if (memoria.size >= 1000) {
        for (const [chave, v] of memoria) if (v.ate <= t) memoria.delete(chave);
        if (memoria.size >= 1000) memoria.clear();
      }
      memoria.set(token, { usuario, ate: t + validadeMs });
    }
    return usuario;
  };
}
