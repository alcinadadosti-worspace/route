import type {
  CentroDistribuicao,
  Cliente,
  ConfigGeral,
  Entrega,
  Pedido,
  PosicaoMotorista,
  Rota,
  StatusMapeamento,
  StatusPedido,
  Trilha,
  TrilhaBruta,
  Usuario,
} from '@rota/shared';
import {
  clientesDaRota,
  type ConflitoPublicacao,
  type EscritaTransacao,
  type LeituraTransacao,
  type PedidoCancelado,
  type Repositorio,
  type Revendedora,
} from './repositorio.js';

type ComId<T> = { id: string } & T;

/** Vira 404 com esta mensagem no tratador de erros da API. */
export class ForaDoCd extends Error {
  readonly statusCode = 404;
  constructor(oQue: string) {
    super(`${oQue} de outro CD — só a conta desse CD ou a geral mexe nisso`);
  }
}

/**
 * O banco visto por uma conta de UM CD. A trava fica aqui, na camada de dados,
 * e não em cada endpoint: são mais de trinta, e bastaria esquecer um — ou criar
 * o próximo sem lembrar — para uma conta de Penedo ler Palmeira. Classe que
 * implementa a interface inteira, e não um Proxy, pela mesma razão: método novo
 * no `Repositorio` não compila até alguém decidir o que ele mostra a cada CD.
 *
 * - PEDIDO é do CD do `cdId`; sem CD reconhecido, só a conta geral o vê.
 * - ROTA é do CD de onde ela parte (`origemCdId`).
 * - CLIENTE não tem CD: é de quem tem pedido dele. Com pedido nos dois, os dois
 *   veem; sem pedido nenhum, só a geral.
 * - A base de revendedoras é comum: serve para reconhecer nome, não é operação.
 *
 * O que não é do CD se comporta como INEXISTENTE. Alguns métodos passam sem
 * filtro DE PROPÓSITO, e cada um diz por quê: esconder neles o outro CD
 * estragaria dado que os dois compartilham.
 *
 * A IMPORTAÇÃO não usa esta classe: o dedupe e o casamento de nomes precisam da
 * base inteira. Ela recebe o CD e ignora as linhas do outro.
 */
export class RepositorioDoCd implements Repositorio {
  /**
   * Clientes que já se sabe serem deste CD — alimentado por todo pedido e rota
   * que passa por aqui. A aba Rotas relê os clientes dos pedidos a cada ação;
   * sem isto, cada releitura custaria também os pedidos deles.
   */
  private conhecidos = new Set<string>();

  constructor(
    private base: Repositorio,
    private cd: string,
  ) {}

  private pedidoDaqui<P extends Pick<Pedido, 'cdId' | 'clienteId'>>(p: P | null): p is P {
    if (!p || p.cdId !== this.cd) return false;
    this.conhecidos.add(p.clienteId);
    return true;
  }

  private rotaDaqui<R extends Rota>(r: R | null): r is R {
    if (!r || r.origemCdId !== this.cd) return false;
    for (const id of clientesDaRota(r)) this.conhecidos.add(id);
    return true;
  }

  private async idsDosClientes(): Promise<Set<string>> {
    const ids = await this.base.idsDeClientesDoCd(this.cd);
    for (const id of ids) this.conhecidos.add(id);
    return ids;
  }

  /** Dos ids pedidos, os que são de clientes deste CD. */
  private async clientesDaqui(ids: string[]): Promise<Set<string>> {
    const duvida = [...new Set(ids)].filter((id) => !this.conhecidos.has(id));
    // Poucos: pergunta por cliente. Muitos (API recém-acordada): uma consulta só.
    if (duvida.length > 30) await this.idsDosClientes();
    else {
      await Promise.all(
        duvida.map(async (id) => {
          (await this.base.pedidosDoCliente(id)).some((p) => this.pedidoDaqui(p));
        }),
      );
    }
    return new Set(ids.filter((id) => this.conhecidos.has(id)));
  }

  private async exigirCliente(id: string): Promise<void> {
    if (!(await this.clientesDaqui([id])).has(id)) throw new ForaDoCd('Cliente');
  }

  /* ---------- pedidos ---------- */

  async obterPedido(id: string): Promise<Pedido | null> {
    const p = await this.base.obterPedido(id);
    return this.pedidoDaqui(p) ? p : null;
  }
  async listarPedidos(): Promise<Array<ComId<Pedido>>> {
    return (await this.base.listarPedidos()).filter((p) => this.pedidoDaqui(p));
  }
  async pedidosAtivos(): Promise<Array<ComId<Pedido>>> {
    return (await this.base.pedidosAtivos()).filter((p) => this.pedidoDaqui(p));
  }
  async pedidosPorCodigo(codigo: string): Promise<Array<ComId<Pedido>>> {
    return (await this.base.pedidosPorCodigo(codigo)).filter((p) => this.pedidoDaqui(p));
  }
  async pedidosComStatus(status: StatusPedido): Promise<Array<ComId<Pedido>>> {
    return (await this.base.pedidosComStatus(status)).filter((p) => this.pedidoDaqui(p));
  }
  async pedidosPorIds(ids: string[]): Promise<Array<ComId<Pedido>>> {
    return (await this.base.pedidosPorIds(ids)).filter((p) => this.pedidoDaqui(p));
  }
  contarPedidosComStatus(status: StatusPedido): Promise<number> {
    return this.base.contarPedidosComStatus(status, this.cd);
  }
  async clientesComEntregaPendente(): Promise<Set<string>> {
    return new Set((await this.pedidosComStatus('pendente_de_mapeamento')).map((p) => p.clienteId));
  }
  /** SEM filtro: quem chama realinha TODOS os pedidos do cliente quando o ponto
   * dele muda. Pulando o do outro CD, ele ficaria "pronto" sem coordenada. */
  pedidosDoCliente(clienteId: string): Promise<Array<ComId<Pedido>>> {
    return this.base.pedidosDoCliente(clienteId);
  }
  /** SEM filtro, pelo mesmo motivo: grava o que `pedidosDoCliente` leu. */
  atualizarPedidosSeStatus(
    alteracoes: Array<{ id: string; statusEsperado: StatusPedido; dados: Pedido }>,
  ): Promise<string[]> {
    return this.base.atualizarPedidosSeStatus(alteracoes);
  }
  async salvarPedido(id: string, pedido: Pedido): Promise<void> {
    if (pedido.cdId !== this.cd) throw new ForaDoCd('Pedido');
    await this.base.salvarPedido(id, pedido);
  }
  async apagarPedido(id: string): Promise<void> {
    if (!(await this.obterPedido(id))) throw new ForaDoCd('Pedido');
    await this.base.apagarPedido(id);
  }
  apagarPedidoSe(id: string, condicao: (pedido: Pedido) => boolean): Promise<boolean> {
    return this.base.apagarPedidoSe(id, (p) => p.cdId === this.cd && condicao(p));
  }
  async anotarRomaneio(registros: Array<{ id: string; romaneio: string }>): Promise<void> {
    const daqui = new Set((await this.pedidosPorIds(registros.map((r) => r.id))).map((p) => p.id));
    await this.base.anotarRomaneio(registros.filter((r) => daqui.has(r.id)));
  }
  // Só existência de número, para não importar duas vezes: base inteira.
  idsDePedidos(): Promise<Set<string>> {
    return this.base.idsDePedidos();
  }
  chavesDePedidos(): Promise<{ ids: Set<string>; idPorNumero: Map<string, string> }> {
    return this.base.chavesDePedidos();
  }
  chavesDosCodigos(codigos: string[]): Promise<{ ids: Set<string>; idPorNumero: Map<string, string> }> {
    return this.base.chavesDosCodigos(codigos);
  }
  idsDeCancelados(): Promise<Set<string>> {
    return this.base.idsDeCancelados();
  }
  canceladosEntre(codigos: string[]): Promise<Set<string>> {
    return this.base.canceladosEntre(codigos);
  }
  registrarCancelados(registros: Array<{ id: string; dados: PedidoCancelado }>): Promise<void> {
    return this.base.registrarCancelados(registros);
  }

  /* ---------- clientes ---------- */

  async obterCliente(id: string): Promise<Cliente | null> {
    return (await this.clientesDaqui([id])).has(id) ? this.base.obterCliente(id) : null;
  }
  async listarClientes(): Promise<Array<ComId<Cliente>>> {
    return this.base.clientesPorIds([...(await this.idsDosClientes())].sort());
  }
  async clientesPorIds(ids: string[]): Promise<Array<ComId<Cliente>>> {
    return this.base.clientesPorIds([...(await this.clientesDaqui(ids))]);
  }
  async clientesComEnderecoEmRevisao(): Promise<Array<ComId<Cliente>>> {
    const todos = await this.base.clientesComEnderecoEmRevisao();
    const daqui = await this.clientesDaqui(todos.map((c) => c.id));
    return todos.filter((c) => daqui.has(c.id));
  }
  idsDeClientesDoCd(cd: string): Promise<Set<string>> {
    return cd === this.cd ? this.idsDosClientes() : Promise.resolve(new Set());
  }
  async salvarCliente(id: string, cliente: Cliente): Promise<void> {
    await this.exigirCliente(id);
    await this.base.salvarCliente(id, cliente);
  }
  async atualizarCliente(id: string, campos: Partial<Cliente>): Promise<void> {
    await this.exigirCliente(id);
    await this.base.atualizarCliente(id, campos);
  }
  /** SEM filtro: ponto repetido (o centro da cidade no lugar da porta) só se
   * descobre comparando com todos, e o vizinho rebaixado pode ser do outro CD. */
  clientesNasLatitudes(lats: number[]): Promise<Array<ComId<Cliente>>> {
    return this.base.clientesNasLatitudes(lats);
  }
  /** SEM filtro: é quem grava o rebaixamento acima. */
  atualizarClientesSe(
    alteracoes: Array<{ id: string; seStatus: StatusMapeamento[]; dados: Partial<Cliente> }>,
  ): Promise<string[]> {
    return this.base.atualizarClientesSe(alteracoes);
  }
  async gravarEmLote(escritas: Parameters<Repositorio['gravarEmLote']>[0]): Promise<void> {
    if (escritas.some((e) => e.colecao === 'pedidos' && e.dados.cdId !== this.cd)) throw new ForaDoCd('Pedido');
    await this.base.gravarEmLote(escritas);
  }

  /* ---------- rotas ---------- */

  async obterRota(id: string): Promise<ComId<Rota> | null> {
    const r = await this.base.obterRota(id);
    return this.rotaDaqui(r) ? r : null;
  }
  async listarRotas(): Promise<Array<ComId<Rota>>> {
    return (await this.base.listarRotas()).filter((r) => this.rotaDaqui(r));
  }
  async rotasAbertas(): Promise<Array<ComId<Rota>>> {
    return (await this.base.rotasAbertas()).filter((r) => this.rotaDaqui(r));
  }
  async rotasDesde(desde: string): Promise<Array<ComId<Rota>>> {
    return (await this.base.rotasDesde(desde)).filter((r) => this.rotaDaqui(r));
  }
  async idsDeRotasEmExecucao(): Promise<string[]> {
    return (await this.rotasAbertas()).filter((r) => r.status === 'em_execucao').map((r) => r.id);
  }
  async salvarRota(id: string, rota: Rota): Promise<void> {
    if (rota.origemCdId !== this.cd) throw new ForaDoCd('Rota');
    await this.base.salvarRota(id, rota);
  }
  async apagarRota(id: string): Promise<void> {
    if (!(await this.obterRota(id))) throw new ForaDoCd('Rota');
    await this.base.apagarRota(id);
  }
  async publicarRotaAtomica(
    id: string,
    rota: Rota,
    statusLido: Record<string, StatusPedido>,
  ): Promise<ConflitoPublicacao | null> {
    if (!this.rotaDaqui(rota)) throw new ForaDoCd('Rota');
    return this.base.publicarRotaAtomica(id, rota, statusLido);
  }
  /**
   * Rota de outro CD é ERRO, não `null`: `null` quer dizer "a rota não existe
   * mais", e o apagar pedido segue dali apagando só o pedido. Um pedido daqui
   * numa rota que parte do outro CD (a conta geral pode montar assim) sumiria
   * deixando a parada dele na rota.
   */
  transacaoNaRota<T>(
    id: string,
    fn: (rota: Rota, ler: LeituraTransacao) => Promise<EscritaTransacao<T>>,
  ): Promise<{ resultado: T } | null> {
    return this.base.transacaoNaRota<T>(id, async (rota, ler) => {
      if (!this.rotaDaqui(rota)) throw new ForaDoCd('Rota');
      return fn(rota, ler);
    });
  }
  /** Os ids vêm sempre de uma lista de rotas já filtrada: conferir de novo
   * custaria reler as rotas a cada volta de 20 s do acompanhamento. */
  posicoesDasRotas(ids: string[]): Promise<Record<string, PosicaoMotorista>> {
    return this.base.posicoesDasRotas(ids);
  }
  apagarPosicao(id: string): Promise<void> {
    return this.base.apagarPosicao(id);
  }

  /* ---------- entregas e trilhas ---------- */

  async listarEntregas(): Promise<Entrega[]> {
    const [entregas, rotas] = await Promise.all([this.base.listarEntregas(), this.listarRotas()]);
    const daqui = new Set(rotas.map((r) => r.id));
    return entregas.filter((e) => daqui.has(e.rotaId));
  }
  async listarEntregasDaRota(rotaId: string): Promise<Entrega[]> {
    return (await this.obterRota(rotaId)) ? this.base.listarEntregasDaRota(rotaId) : [];
  }
  async contarEntregasDaRota(rotaId: string): Promise<number> {
    return (await this.obterRota(rotaId)) ? this.base.contarEntregasDaRota(rotaId) : 0;
  }
  private async soDosClientesDaqui<T extends { clienteId: string }>(itens: T[]): Promise<T[]> {
    const daqui = await this.clientesDaqui(itens.map((i) => i.clienteId));
    return itens.filter((i) => daqui.has(i.clienteId));
  }
  async listarTrilhas(): Promise<Array<ComId<Trilha>>> {
    return this.soDosClientesDaqui(await this.base.listarTrilhas());
  }
  async listarTrilhasBrutasPendentes(): Promise<Array<ComId<TrilhaBruta>>> {
    return this.soDosClientesDaqui(await this.base.listarTrilhasBrutasPendentes());
  }
  async obterTrilhaAtiva(clienteId: string): Promise<ComId<Trilha> | null> {
    return (await this.clientesDaqui([clienteId])).has(clienteId) ? this.base.obterTrilhaAtiva(clienteId) : null;
  }
  // Escritas de trilha: só depois de ler o cliente, que já é filtrado.
  salvarTrilhaBruta(id: string, bruta: TrilhaBruta): Promise<void> {
    return this.base.salvarTrilhaBruta(id, bruta);
  }
  atualizarTrilhaBruta(id: string, campos: Partial<TrilhaBruta>): Promise<void> {
    return this.base.atualizarTrilhaBruta(id, campos);
  }
  salvarTrilha(id: string, trilha: Trilha): Promise<void> {
    return this.base.salvarTrilha(id, trilha);
  }
  atualizarTrilha(id: string, campos: Partial<Trilha>): Promise<void> {
    return this.base.atualizarTrilha(id, campos);
  }
  aplicarProcessamentoDeTrilha(dados: Parameters<Repositorio['aplicarProcessamentoDeTrilha']>[0]): Promise<void> {
    return this.base.aplicarProcessamentoDeTrilha(dados);
  }

  /* ---------- configuração e contas ---------- */

  /** Só o CD dele: sem o outro na lista, o painel nem o oferece, e montar rota
   * ou digitar pedido para ele responde "CD não cadastrado". */
  async obterCds(): Promise<Record<string, CentroDistribuicao>> {
    return Object.fromEntries(Object.entries(await this.base.obterCds()).filter(([id]) => id === this.cd));
  }
  obterConfig(): Promise<ConfigGeral> {
    return this.base.obterConfig();
  }
  /** Conta sem CD marcado aparece: esconder um motorista por falta de marcação
   * impediria de publicar a rota dele. */
  async listarUsuarios(): Promise<Array<ComId<Usuario>>> {
    return (await this.base.listarUsuarios()).filter((u) => !u.cdId || u.cdId === this.cd);
  }

  /* ---------- base de revendedoras: comum aos CDs ---------- */

  gravarRevendedoras(registros: Array<{ id: string; dados: Revendedora }>): Promise<void> {
    return this.base.gravarRevendedoras(registros);
  }
  revendedorasPorChaves(chaves: string[]): Promise<Array<ComId<Revendedora>>> {
    return this.base.revendedorasPorChaves(chaves);
  }
  revendedorasPorIds(ids: string[]): Promise<Array<ComId<Revendedora>>> {
    return this.base.revendedorasPorIds(ids);
  }
  revendedorasComNome(nome: string, limite: number): Promise<Array<ComId<Revendedora>>> {
    return this.base.revendedorasComNome(nome, limite);
  }
  revendedorasComecandoCom(prefixo: string, limite: number): Promise<Array<ComId<Revendedora>>> {
    return this.base.revendedorasComecandoCom(prefixo, limite);
  }
  contarRevendedoras(): Promise<number> {
    return this.base.contarRevendedoras();
  }
}
