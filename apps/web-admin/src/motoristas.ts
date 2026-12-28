import type { Usuario } from '@rota/shared';

/**
 * Quem pode receber uma rota: só MOTORISTA ativo. A lista mostrava todo
 * usuário ativo — o próprio Admin Estoque ("logistica vd penedo, admin")
 * aparecia ao lado do motorista, e uma rota publicada para ele não chegava a
 * celular nenhum.
 *
 * E só os do CD de onde a rota parte. Motorista sem CD marcado continua
 * aparecendo: escondê-lo impediria de publicar.
 */
export function motoristasParaRota<U extends Pick<Usuario, 'papel' | 'ativo' | 'cdId'>>(
  usuarios: U[],
  cdDaRota: string | null = null,
): U[] {
  return usuarios.filter(
    (u) => u.ativo && u.papel === 'motorista' && (!cdDaRota || !u.cdId || u.cdId === cdDaRota),
  );
}

/**
 * Para quem vai a rota. Um motorista só no CD: é ele, sem perguntar. Mais de
 * um: vale o que o operador escolheu, e sem escolha NINGUÉM — o painel deixava
 * marcado o primeiro da lista, e a rota de Palmeira podia sair para o motorista
 * de Penedo sem ninguém ter escolhido isso.
 */
export function motoristaDaRota<U extends { id: string }>(opcoes: U[], escolhido: string): string {
  if (opcoes.length === 1) return opcoes[0]!.id;
  return opcoes.some((u) => u.id === escolhido) ? escolhido : '';
}
