import {
  agruparPorRegiao,
  municipioDoPedido,
  type CentroDistribuicao,
  type Cliente,
  type GrupoSugerido,
  type Pedido,
  type PontoAgrupavel,
} from '@rota/shared';

/**
 * Seleção por cidade na montagem de rota. A cidade da sugestão SOMA à seleção
 * (ou sai dela), em vez de substituí-la: antes, clicar numa cidade apagava a
 * escolha anterior, e não havia como levar duas cidades vizinhas na mesma rota
 * sem marcar caixa por caixa.
 *
 * Só conta o que AINDA está pronto: a sugestão é de quando foi pedida, e os
 * pedidos de uma cidade que entrou numa rota publicada não voltam a ela —
 * contá-los deixaria a cidade "marcada em parte" para sempre, sem como tirar.
 */

export type MarcacaoDoGrupo = boolean | 'mixed';

export function estadoDoGrupo(
  ids: string[],
  prontos: ReadonlySet<string>,
  selecionados: ReadonlySet<string>,
): { vivos: string[]; marcado: MarcacaoDoGrupo } {
  const vivos = ids.filter((id) => prontos.has(id));
  const marcados = vivos.filter((id) => selecionados.has(id)).length;
  return {
    vivos,
    marcado: marcados === 0 ? false : marcados === vivos.length ? true : 'mixed',
  };
}

export function alternarGrupo(
  ids: string[],
  prontos: ReadonlySet<string>,
  selecionados: ReadonlySet<string>,
): Set<string> {
  const { vivos, marcado } = estadoDoGrupo(ids, prontos, selecionados);
  const proximo = new Set(selecionados);
  // Marcada só em parte (o operador desmarcou um pedido na lista): o clique
  // completa a cidade, que é o que se espera ao clicar nela.
  for (const id of vivos) {
    if (marcado === true) proximo.delete(id);
    else proximo.add(id);
  }
  return proximo;
}

/**
 * A sugestão de cidades calculada NO PAINEL, com os pedidos e clientes que a
 * tela já leu — as mesmas regras do `/api/rotas/agrupamento`: só pronto, do
 * CD pedido (pedido sem CD reconhecido entra em qualquer um), com ponto no
 * mapa, e o endereço de entrega (8.4) mandando sobre o cadastro no ponto e no
 * município.
 *
 * Por que aqui e não no servidor: a sugestão pedida ao servidor era de quando
 * foi pedida. O pedido que ficava pronto depois (baixa "não entregue",
 * Localizar, liberação) não contava no cartão da cidade — o clique não o
 * marcava e o cartão dizia "✓ PENEDO" com ele de fora — e a cidade que
 * ganhava o primeiro pronto não tinha cartão. Repedir a cada "Atualizar"
 * relia pedidos e clientes INTEIROS uma segunda vez (o `carregar` já lê), o
 * dobro da cota do Firestore. Calculada sobre o que está na tela, ela anda
 * junto com a lista de prontos e não custa leitura nenhuma.
 */
export function gruposNoPainel(
  pedidos: Array<{ id: string } & Pick<Pedido, 'status' | 'clienteId' | 'cdId' | 'usarEnderecoEntrega' | 'enderecoEntrega' | 'coordenadaEntrega'>>,
  clientes: Record<string, Pick<Cliente, 'enderecoFiscal' | 'coordenada'>>,
  cds: Record<string, Pick<CentroDistribuicao, 'coordenada'>>,
  cdId: string | null,
): GrupoSugerido[] {
  const pontos: PontoAgrupavel[] = [];
  for (const pedido of pedidos) {
    if (pedido.status !== 'pronto_para_rota') continue;
    if (cdId && pedido.cdId && pedido.cdId !== cdId) continue;
    const cliente = clientes[pedido.clienteId];
    const coordenada =
      pedido.usarEnderecoEntrega === true ? (pedido.coordenadaEntrega ?? null) : (cliente?.coordenada ?? null);
    if (!coordenada) continue;
    pontos.push({ id: pedido.id, coordenada, municipio: municipioDoPedido(pedido, cliente) ?? '' });
  }
  const cd = cdId && Object.prototype.hasOwnProperty.call(cds, cdId) ? cds[cdId] : undefined;
  return agruparPorRegiao(pontos, { origem: cd?.coordenada ?? null });
}
