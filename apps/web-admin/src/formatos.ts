import { diaEmAlagoas, formatarDia, SEM_DADO } from '@rota/shared';

/**
 * Número com uma casa, como se escreve aqui: `1.284,6` e não `1284.6`. É o
 * formato do PDF da rota (`roteiro.ts` usa este mesmo): a tela de Rotas
 * mostrava o número cru do banco — "1284.6" na tabela, "52.6 km do CD" no
 * cartão da cidade, "3.5 km de MARIA" na posição do motorista — ao lado do
 * papel que dizia "1.284,6 km".
 */
const UMA_CASA = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });

export function numeroPtBr(valor: number | null | undefined): string {
  return typeof valor === 'number' && Number.isFinite(valor) ? UMA_CASA.format(valor) : SEM_DADO;
}

/**
 * `16/10` do DIA EM ALAGOAS de um instante gravado em UTC (`toISOString()`).
 * Cortar os 10 primeiros caracteres dava o dia de Greenwich: o pedido tirado
 * da rota às 21h40 do dia 28 aparecia como "saiu desta rota em 29/10". Data
 * torta vira traço — `Intl` estoura com data inválida, e a linha derrubaria a
 * tela de Rotas inteira.
 */
export function diaDoInstante(iso: string | null | undefined, ano = false): string {
  if (!iso) return SEM_DADO;
  const instante = new Date(iso);
  if (Number.isNaN(instante.getTime())) return SEM_DADO;
  return formatarDia(diaEmAlagoas(instante), ano);
}
