import type { Rota } from '@rota/shared';

/**
 * Qual rota o motorista vê, entre as que a consulta trouxe (últimos 7 dias, só
 * dele). O app mostra UMA — a tela é para dirigir, não para escolher.
 *
 * Estava inline no hook e sem teste, justamente a regra em que mais importa
 * saber a resposta exata: "publiquei outra rota para ele no meio da primeira,
 * e agora?".
 *
 * A ordem de decisão:
 *  1. rota ATIVA (não concluída) ganha de concluída — terminado o dia, ele
 *     continua vendo o resumo do que fez, mas nunca no lugar de trabalho aberto;
 *  2. entre ativas, a data mais RECENTE — uma rota de ontem esquecida em
 *     execução não pode segurar a de hoje para sempre;
 *  3. empate na data: a JÁ INICIADA (`em_execucao`) vem primeiro — publicar a
 *     segunda rota do dia não pode esconder aquela que ele está no meio de
 *     executar, com paradas entregues e o resto por entregar;
 *  4. ainda empatado (as duas só publicadas, nenhuma iniciada): a publicada por
 *     último. É o caso em que a rota nova SUBSTITUI a anterior na tela dele.
 */
export function escolherRotaAtiva<T extends { id: string } & Rota>(rotas: T[]): T | null {
  const validas = rotas.filter((r) => r.status !== 'rascunho');
  const ativas = validas.filter((r) => r.status !== 'concluida');
  const candidatas = [...(ativas.length > 0 ? ativas : validas)];
  candidatas.sort(
    (a, b) =>
      b.data.localeCompare(a.data) ||
      Number(b.status === 'em_execucao') - Number(a.status === 'em_execucao') ||
      (b.publicadaEm ?? '').localeCompare(a.publicadaEm ?? ''),
  );
  return candidatas[0] ?? null;
}

export type AbaRota = 'abertas' | 'fechadas';

/**
 * As duas listas do motorista. ABERTAS primeiro pela data mais próxima de hoje
 * (é o trabalho); FECHADAS em ordem inversa, que é como se lê histórico — o
 * último dia no topo.
 */
export function separarRotas<T extends { id: string } & Rota>(
  rotas: T[],
): Record<AbaRota, T[]> {
  const validas = rotas.filter((r) => r.status !== 'rascunho');
  const porDataDesc = (a: T, b: T) =>
    b.data.localeCompare(a.data) || (b.publicadaEm ?? '').localeCompare(a.publicadaEm ?? '');
  return {
    abertas: validas.filter((r) => r.status !== 'concluida').sort(porDataDesc),
    fechadas: validas.filter((r) => r.status === 'concluida').sort(porDataDesc),
  };
}

/**
 * Quanto falta numa rota — o número que decide o texto do aviso de fechar.
 * Conta as EXCEÇÕES também: desde que o app as confirma na porta, fechar com
 * uma exceção em aberto é fechar com uma entrega por fazer.
 */
export function paradasPorResolver(rota: Rota): number {
  return [...rota.paradas, ...(rota.excecoes ?? [])].filter(
    (p) => p.status !== 'entregue' && p.status !== 'insucesso',
  ).length;
}

/**
 * Rota FECHADA não recebe confirmação. Confirmar nela não "acrescenta uma
 * entrega": `aplicarResultadoParada` devolve `em_execucao`, e a rota que o
 * motorista fechou reabria sozinha, apagava o horário do fechamento e mudava o
 * relatório do dia. A lista já escondia o botão; o mapa e a navegação não — o
 * balão do mapa oferecia "Navegar até aqui" em rota fechada. Reabrir é decisão
 * dele, pelo botão "Reabrir rota".
 */
export function rotaAceitaConfirmacao(rota: Pick<Rota, 'status'>): boolean {
  return rota.status !== 'concluida';
}

/** O que dizer quando a confirmação é recusada por a rota estar fechada: o que fazer, não só "não". */
export const AVISO_ROTA_FECHADA =
  'Esta rota está FECHADA — confirmar agora a reabriria sem você decidir.\n\n' +
  'Para registrar esta parada: feche a navegação, vá à aba "Fechadas" e toque em ' +
  '"↺ Reabrir rota". Depois confirme de novo.';

/** Exceções (sem ponto) ainda em aberto — confirmadas na porta ou na baixa do escritório. */
export function excecoesPorResolver(rota: Rota): number {
  return (rota.excecoes ?? []).filter((e) => e.status !== 'entregue' && e.status !== 'insucesso').length;
}
