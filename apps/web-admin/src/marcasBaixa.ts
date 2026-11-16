import type { ResultadoBaixa, Rota } from '@rota/shared';

/**
 * As marcas da baixa em preparo só valem para parada ainda EM ROTA da rota
 * aberta. Enquanto o Admin marca, o app do motorista pode confirmar a mesma
 * parada (a fila offline sincroniza quando ele volta ao sinal) e o painel
 * funde esse resultado a cada 20 s; ou a parada sai da rota (pedido apagado,
 * cancelado no ERP). Os botões dela somem, mas a marca ficava: o "REGISTRAR
 * BAIXA" mandava a marca invisível e o servidor recusava a baixa INTEIRA ("ANA
 * já tem resultado registrado"), sem como desmarcar só aquela — "Limpar
 * marcas" perdia todas as outras.
 *
 * Devolve o MESMO objeto quando nada sai, para o efeito que poda não
 * redesenhar a tela à toa.
 */
export function podarMarcasBaixa(
  marcas: Record<string, ResultadoBaixa>,
  rota: Pick<Rota, 'paradas' | 'excecoes'> | undefined,
): { marcas: Record<string, ResultadoBaixa>; tiradas: Array<{ pedidoId: string; nome: string | null }> } {
  const ids = Object.keys(marcas);
  if (ids.length === 0) return { marcas, tiradas: [] };
  const porPedido = new Map(
    [...(rota?.paradas ?? []), ...(rota?.excecoes ?? [])].map((p) => [p.pedidoId, p] as const),
  );
  const tiradas = ids
    .filter((id) => porPedido.get(id)?.status !== 'em_rota')
    .map((id) => ({ pedidoId: id, nome: porPedido.get(id)?.nome ?? null }));
  if (tiradas.length === 0) return { marcas, tiradas };
  const restantes = { ...marcas };
  for (const t of tiradas) delete restantes[t.pedidoId];
  return { marcas: restantes, tiradas };
}

/** O que dizer ao Admin quando uma marca sai sozinha — avisar, não decidir calado. */
export function avisoDasMarcasTiradas(tiradas: Array<{ nome: string | null }>): string {
  const nomes = tiradas.map((t) => t.nome).filter((n): n is string => Boolean(n));
  const semNome = tiradas.length - nomes.length;
  const quem = [
    ...nomes,
    ...(semNome > 0 ? [`${semNome} parada(s) que saíram da rota`] : []),
  ].join(', ');
  return (
    `A marca de baixa saiu de: ${quem}. A parada já tem resultado (o app do motorista confirmou) ` +
    'ou deixou de ser desta rota. Confira as outras marcas e registre.'
  );
}

/**
 * Quantas paradas (e exceções) desta rota o motorista já confirmou PELO APP —
 * resolvidas sem a marca da baixa do painel. Com o motorista usando o app
 * (rota própria ou automatizada), a baixa do painel vira exceção: confirmação
 * feita sem sinal ainda pode estar no celular dele, e o painel dando "não
 * entregue" no mesmo pedido devolveria à montagem uma entrega que aconteceu.
 */
export function confirmadasPeloApp(rota: Pick<Rota, 'paradas' | 'excecoes'>): number {
  return [...rota.paradas, ...(rota.excecoes ?? [])].filter(
    (p) => (p.status === 'entregue' || p.status === 'insucesso') && !p.baixaNoPainel,
  ).length;
}
