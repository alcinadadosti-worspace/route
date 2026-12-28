import {
  chaveDePonto,
  ehEnderecoRural,
  enderecosDivergem,
  formatarDia,
  normalizarTelefone,
  pontosRepetidos,
  type Cliente,
  type Pedido,
  type RelatorioImportacao,
  type StatusMapeamento,
  type StatusPedido,
} from '@rota/shared';
import {
  enderecoDeBloco,
  extrairCoordenada,
  lerPlanilha,
  type LinhaPlanilha,
} from './planilha.js';
import { nomeComDocumento } from './documento-no-nome.js';
import { enderecoEhMaisNovo } from './endereco-mais-novo.js';
import type { Repositorio } from '../db/repositorio.js';
import { removerPedido } from '../rotas/remover.js';
import { FORMATO_CODIGO_PEDIDO } from '../rotas/comum.js';

/**
 * Importação pela PLANILHA do ERP (`ConsultaPedidos_*.xlsx`) — o caminho que
 * substitui o XML no dia a dia (decisão de 01/08/2026).
 *
 * O que a planilha tem e a NF-e não tem: `Tipo de Entrega` explícito (rota ×
 * retirada, sem inferência), `SituaçãoComercial` (cancelamento, que na nota
 * mora num documento que o ERP não exporta), coordenada GPS digitada no
 * cadastro de ~50 revendedoras e os pontos de referência da entrega.
 *
 * ESCALA MANDOU NO DESENHO. A primeira versão fazia como o fluxo de XML — um
 * `get`/`set` por documento e geocodificação embutida — e não terminava: com
 * 2019 linhas × ~5 idas ao Firestore a 134 ms cada (medido em produção), eram
 * ~67 s só de banco, mais ~20 s de Google. O proxy do Render cortava a
 * requisição antes do fim e o navegador reportava "erro de CORS", que despista
 * completamente. Agora:
 *
 * 1. UMA consulta traz os ids de pedidos (dedupe) e UMA traz os clientes;
 * 2. tudo é decidido em memória;
 * 3. as escritas vão num `BulkWriter` só;
 * 4. a GEOCODIFICAÇÃO SAI DAQUI — vira passo próprio, em lotes, com progresso
 *    na tela (`/api/geocodificacoes`). Além de caber no tempo, dá ao Admin Estoque
 *    controle sobre uma chamada que é PAGA.
 */

/** Estrutura comercial do ERP → CD da operação. Códigos dados pelo usuário em
 * 01/08/2026 e conferidos no ciclo 11 (1.048 = 1337 pedidos, 1.515 = 664;
 * 18 "Consumidor Final" vêm sem estrutura). A série da NF-e acompanha o CD —
 * medido nas 3507 notas: Penedo emite série 1, Palmeira série 0. */
const CD_POR_ESTRUTURA: Record<string, { cdId: string; serie: number }> = {
  '1048': { cdId: 'penedo', serie: 1 },
  '1515': { cdId: 'palmeira', serie: 0 },
};
/** `CodCD` → CD. Conferido no ciclo 11: 542 acompanha a estrutura 1.048 em
 * 1337/1337 linhas e 684 a 1.515 em 664/664. É o que identifica o CD do
 * "Consumidor Final" (18 por ciclo), que vem sem estrutura — e entrava sem
 * CD, com série 0, aparecendo nas cidades do outro galpão. */
const CD_POR_CODCD: Record<string, { cdId: string; serie: number }> = {
  '542': { cdId: 'penedo', serie: 1 },
  '684': { cdId: 'palmeira', serie: 0 },
};

/** O `CodCD` do CD (o inverso do mapa acima): o pedido digitado escolhe o CD
 * pelo nome, e o miolo da importação o reconhece pelo código. */
export function codCdDoCd(cdId: string): string | null {
  return Object.entries(CD_POR_CODCD).find(([, cd]) => cd.cdId === cdId)?.[0] ?? null;
}

/** O CD de um `CodCD` do ERP. */
export function cdDoCodCd(codCd: string): string | null {
  return CD_POR_CODCD[codCd]?.cdId ?? null;
}

export function relatorioVazio(): RelatorioImportacao {
  return {
    total: 0,
    importados: 0,
    duplicados: 0,
    rejeitados: [],
    prontosParaRota: 0,
    pendentesDeMapeamento: 0,
    pendentesDeDecisao: 0,
    retiradas: 0,
    canceladas: 0,
    geocodificados: 0,
    aproximados: 0,
    alertas: [],
    porCd: {},
    semCarga: 0,
  };
}

/** Conta de um CD só não importa o que não se sabe de quem é: entraria sem CD,
 * e ela mesma não o veria depois. */
export const MOTIVO_SEM_CD = 'CD não reconhecido — só a conta geral importa este pedido';

export async function importarPlanilha(
  nomeArquivo: string,
  conteudo: Uint8Array,
  repo: Repositorio,
  opcoes: { cdPermitido?: string | null } = {},
): Promise<RelatorioImportacao> {
  const relatorio = relatorioVazio();
  const leitura = lerPlanilha(conteudo);
  if (!leitura.ok) {
    relatorio.total = 1;
    relatorio.rejeitados.push({ arquivo: nomeArquivo, motivo: leitura.motivo });
    return relatorio;
  }
  await importarLinhas(leitura.linhas, repo, relatorio, opcoes);
  return relatorio;
}

/**
 * O miolo da importação, a partir de linhas JÁ LIDAS: é o mesmo para a
 * planilha do ERP e para o romaneio do Boticário (que vira `LinhaPlanilha`
 * depois de casar cada destinatária com o cadastro). Assim o romaneio herda,
 * sem cópia, o dedupe, a revisão de endereço, o ponto repetido e a fila da
 * localização paga.
 *
 * `clientesExistentes` evita reler a coleção quando quem chama já leu (o
 * romaneio lê para casar os nomes).
 *
 * `cdPermitido`: a conta que importa é de um CD só. As linhas do outro nem são
 * olhadas — nem as canceladas, que apagariam pedido de lá. O `repo` continua o
 * da base INTEIRA: com ele filtrado, o pedido que já entrou pelo outro CD não
 * contaria como repetido e seria gravado por cima.
 */
export async function importarLinhas(
  linhasLidas: LinhaPlanilha[],
  repo: Repositorio,
  relatorio: RelatorioImportacao,
  opcoes: { clientesExistentes?: Array<{ id: string } & Cliente>; cdPermitido?: string | null } = {},
): Promise<void> {
  // Pedidos e cancelados: só os códigos DESTAS linhas. Ler a coleção inteira
  // (que só cresce: cada entrega fica) para conferir um romaneio de 40 linhas
  // — ou UM pedido digitado — custava o histórico todo a cada importação. Os
  // clientes continuam inteiros: o ponto repetido é procurado entre todos.
  const codigos = linhasLidas.flatMap((l) => [l.codigoPedido, ...(l.codigoExterno ? [l.codigoExterno] : [])]);
  const [chaves, clientesExistentes, cancelados] = await Promise.all([
    repo.chavesDosCodigos(codigos),
    opcoes.clientesExistentes ?? repo.listarClientes(),
    repo.canceladosEntre(codigos),
  ]);
  /** Id do pedido que já existe para este código: o da própria planilha, ou o
   * do XML do mesmo pedido (id = chave de 44 dígitos, `numeroPedido` = código). */
  const idExistente = (codigo: string): string | undefined =>
    chaves.ids.has(codigo) ? codigo : chaves.idPorNumero.get(codigo);
  const clientes = new Map<string, Cliente>(
    clientesExistentes.map(({ id, ...c }) => [id, c as Cliente]),
  );
  // A cliente de fora da base que o Admin ligou à revendedora ("É ela") — ou
  // que um romaneio casou com a base depois — é ELA: o pedido da planilha com
  // o código dela vai para esse cliente, como o casador do romaneio já faz.
  // Antes a planilha criava o cliente do código, sem ponto; dali em diante o
  // romaneio caía nele, e o pin, a trilha e o "como chegar" ficavam órfãos.
  const ligadoAoCodigo = new Map<string, string>();
  for (const [id, c] of clientes) {
    if (c.codigoErp && c.codigoErp !== id && !clientes.has(c.codigoErp) && !ligadoAoCodigo.has(c.codigoErp)) {
      ligadoAoCodigo.set(c.codigoErp, id);
    }
  }
  const linhas = linhasLidas.map((l) => {
    const ligado = ligadoAoCodigo.get(l.pessoa);
    return ligado ? { ...l, pessoa: ligado } : l;
  });

  const escritasDePedido: Array<{ colecao: 'pedidos'; id: string; dados: Pedido }> = [];
  /**
   * UMA escrita por cliente, não uma por linha. A mesma revendedora costuma ter
   * várias notas no ciclo (2019 pedidos para 1366 clientes): empilhar uma
   * escrita por linha mandaria ~650 gravações redundantes ao banco e — pior —
   * misturaria um `set` do doc inteiro (1ª linha, cliente novo) com `merge`s
   * parciais (linhas seguintes) do MESMO documento no mesmo lote, cuja ordem
   * relativa não vale a pena depender. Acumular o estado final aqui resolve os
   * dois de uma vez.
   */
  const escritasDeCliente = new Map<
    string,
    { dados: Partial<Cliente>; merge: boolean }
  >();
  const vistos = new Set<string>();
  /** Um alerta de revisão POR CLIENTE, não por linha: a mesma revendedora tem
   * várias notas no ciclo, e repetir o aviso a cada uma afogaria os alertas
   * raros — a mesma inundação já consertada no aviso de retirada. */
  const revisaoAlertada = new Set<string>();
  const canceladosJaImportados: Array<{ linha: LinhaPlanilha; id: string }> = [];
  /** Cancelados vistos pela PRIMEIRA vez nesta remessa — viram marca no banco. */
  const canceladosNovos: LinhaPlanilha[] = [];
  /** Cancelados desta planilha: a linha ativa do MESMO código mais abaixo não
   * pode entrar — ela entraria e ficaria marcada como cancelada, e nunca mais
   * seria apagada. */
  const canceladosAqui = new Set<string>();
  /** Pedido que JÁ existia (entrou antes pela planilha) e agora veio num
   * romaneio: ganha o número da folha, senão a busca por ela não o achava. */
  const romaneioDosRepetidos = new Map<string, string>();
  /** Ponto (pin do cadastro, rebaixamento) de cliente que JÁ estava no banco:
   * gravado depois do lote, só se o status ainda é o lido. */
  const pontosCondicionais = new Map<string, { seStatus: StatusMapeamento[]; dados: Partial<Cliente> }>();
  /** Um aviso de nome-documento por cliente, não por linha. */
  const nomeAlertado = new Set<string>();
  let pinsDoCadastro = 0;
  let aGeocodificar = 0;

  for (const linha of linhas) {
    relatorio.total += 1;
    const rotulo = `pedido ${linha.codigoPedido}`;
    const cd =
      (linha.estrutura ? CD_POR_ESTRUTURA[linha.estrutura] : undefined) ??
      (linha.codCd ? CD_POR_CODCD[linha.codCd] : undefined);
    if (opcoes.cdPermitido && cd?.cdId !== opcoes.cdPermitido) {
      if (cd) relatorio.foraDoCd = (relatorio.foraDoCd ?? 0) + 1;
      else relatorio.rejeitados.push({ arquivo: rotulo, motivo: MOTIVO_SEM_CD });
      continue;
    }
    // CPF ou e-mail no NomePessoa (a regra do leitor do cadastro): o documento
    // não vai para o cliente, para o relatório nem para a tela do motorista —
    // mas o pedido ENTRA. Travar a entrega por causa do nome seria pior.
    const nomeEhDocumento = nomeComDocumento(linha.nome);
    const nome = nomeExibivel(linha);

    // Fora de Alagoas não se atende (decisão do usuário): rejeita com motivo,
    // em vez de importar um destino que nenhuma rota alcança.
    if (linha.enderecoEntrega.uf.trim().toUpperCase() !== 'AL') {
      relatorio.rejeitados.push({
        arquivo: rotulo,
        motivo: `UF ${linha.enderecoEntrega.uf || '?'} — a operação atende só AL`,
      });
      continue;
    }

    // Código do pedido e da pessoa viram ID de documento: no ERP são só dígitos
    // (9 no pedido, em 100% das linhas reais). Qualquer outra coisa ("__1__" é
    // id reservado do banco) era recusada na gravação — e derrubava a remessa.
    // Duas exceções, ambas do ROMANEIO: pedido do site vem como "160000001-1",
    // e a destinatária fora do cadastro ganha id de 64 hex (`idSemCadastro`).
    if (
      !FORMATO_CODIGO_PEDIDO.test(linha.codigoPedido) ||
      !/^(\d{1,20}|[0-9a-f]{64})$/.test(linha.pessoa)
    ) {
      relatorio.rejeitados.push({
        arquivo: rotulo,
        motivo: 'CodigoPedido ou Pessoa fora do formato do ERP (só dígitos)',
      });
      continue;
    }

    // `Tipo de Entrega` desconhecido: rejeitar, nunca chutar. Um rótulo novo do
    // ERP classificado no palpite mandaria caminhão para quem retira (ou o
    // contrário) sem ninguém perceber.
    if (linha.tipoEntrega === null) {
      relatorio.rejeitados.push({
        arquivo: rotulo,
        motivo: `Tipo de Entrega desconhecido ("${linha.tipoEntregaBruto}") — atualizar o importador`,
      });
      continue;
    }

    // Já cancelado numa importação anterior: uma planilha mais velha, de quando
    // ele ainda estava ativo, conta como repetida — não o traz de volta.
    // O pedido do site responde também pelo código da folha do romaneio
    // (`codigoExterno`): soltado pelas duas fontes, entrava duas vezes.
    const idJa = idExistente(linha.codigoPedido) ?? (linha.codigoExterno ? idExistente(linha.codigoExterno) : undefined);
    const jaExiste =
      idJa !== undefined ||
      vistos.has(linha.codigoPedido) ||
      (!!linha.codigoExterno && vistos.has(linha.codigoExterno)) ||
      cancelados.has(linha.codigoPedido) ||
      (!!linha.codigoExterno && cancelados.has(linha.codigoExterno));

    // Cancelado no ERP: não entra, e o que JÁ tinha entrado numa importação
    // anterior é apagado depois das gravações (ver `apagarCancelado`).
    if (linha.cancelada) {
      relatorio.canceladas = (relatorio.canceladas ?? 0) + 1;
      // Já tratado antes (apagado, ou alertado): repetir o alerta a cada
      // planilha que o traz afogaria os novos.
      if (cancelados.has(linha.codigoPedido)) continue;
      if (idJa !== undefined) {
        canceladosAqui.add(linha.codigoPedido);
        canceladosJaImportados.push({ linha, id: idJa });
        canceladosNovos.push(linha);
      } else if (!vistos.has(linha.codigoPedido)) {
        canceladosAqui.add(linha.codigoPedido);
        canceladosNovos.push(linha);
      } else {
        // Ativo numa linha e cancelado noutra da MESMA planilha: não dá para
        // saber qual vale, e o ativo já está na fila de gravação. Fica e avisa.
        relatorio.alertas.push({
          clienteId: linha.pessoa,
          nome,
          mensagem: `Pedido ${linha.codigoPedido} aparece ativo E cancelado na mesma planilha — ficou importado. Confira no ERP e, se estiver cancelado, apague pela aba Pedidos.`,
        });
      }
      continue;
    }

    if (canceladosAqui.has(linha.codigoPedido)) {
      relatorio.alertas.push({
        clienteId: linha.pessoa,
        nome,
        mensagem: `Pedido ${linha.codigoPedido} aparece cancelado E ativo na mesma planilha — ficou como cancelado. Confira no ERP.`,
      });
      continue;
    }

    if (jaExiste) {
      // Nem o "Entregue" do ERP mexe no que já está aqui: ele marca sozinho
      // depois de 6 dias, e um pedido esperando rota sairia da montagem sem
      // ter sido entregue. O estado daqui (baixa, liberação) é o que vale.
      relatorio.duplicados += 1;
      if (linha.romaneio && idJa !== undefined) romaneioDosRepetidos.set(idJa, linha.romaneio);
      continue;
    }
    vistos.add(linha.codigoPedido);
    if (linha.codigoExterno) vistos.add(linha.codigoExterno);

    relatorio.porCd[cd?.cdId ?? '—'] = (relatorio.porCd[cd?.cdId ?? '—'] ?? 0) + 1;

    // Retirada usa o endereço do CADASTRO: o bloco de entrega dessas linhas
    // traz o endereço do PRÓPRIO CD (é para lá que a revendedora vai), e
    // gravá-lo no cliente apontaria toda entrega futura para o galpão.
    const linhaDeRota = linha.tipoEntrega === 'rota';
    const endereco = enderecoDeBloco(
      linhaDeRota ? linha.enderecoEntrega : linha.enderecoCadastro,
    );
    const telefone = normalizarTelefone(linha.telefone);
    // Numa linha de retirada o bloco de entrega descreve o CD: referência e
    // coordenada de lá não podem virar dado do CLIENTE — um pin no galpão é o
    // "ponto errado com cara de certo" que esta base mais teme.
    const referencia = (
      linhaDeRota
        ? linha.enderecoEntrega.referencia || linha.enderecoCadastro.referencia
        : linha.enderecoCadastro.referencia
    ).trim();
    // A linha de retirada não estabelece o LUGAR do cliente: nem o endereço,
    // nem o pin. O bloco de entrega dela descreve o CD (pin no galpão mandaria
    // toda entrega futura para lá), mas o GPS do CADASTRO também não pode
    // entrar por aqui: quem só retirou ainda não tem lugar de ENTREGA
    // estabelecido, e um pin gravado agora faz a PRIMEIRA linha de rota da
    // revendedora parecer mudança de endereço — cliente com pin + endereço
    // divergente abre revisão — prendendo na aba Decisões um pedido que nunca
    // mudou de lugar. Dava para reproduzir só reordenando duas linhas do mesmo
    // arquivo. O GPS não se perde: a primeira linha de rota lê a MESMA coluna
    // do cadastro.
    const pinDoCadastro = linhaDeRota
      ? (linha.pin ??
        extrairCoordenada([
          linha.enderecoCadastro.complemento,
          linha.enderecoCadastro.referencia,
          linha.enderecoEntrega.complemento,
          linha.enderecoEntrega.referencia,
        ]))
      : null;
    const gpsDoCadastroNaRetirada = linhaDeRota
      ? null
      : extrairCoordenada([linha.enderecoCadastro.complemento, linha.enderecoCadastro.referencia]);

    const existente = clientes.get(linha.pessoa);
    let cliente: Cliente;
    let enderecoAnterior: Cliente['enderecoFiscal'] | null = null;

    if (!existente) {
      cliente = {
        nome,
        // Sem CPF na planilha (de propósito — LGPD agradece): o código do ERP
        // identifica a revendedora em qualquer conversa com o Admin Estoque.
        // Fora da base não há código: o id é um hash de 64 letras, que na
        // coluna "Documento" só confundia.
        documentoMascarado: linha.foraDoCadastro ? 'fora da base' : `cód. ${linha.pessoa}`,
        telefone,
        email: null,
        enderecoFiscal: endereco,
        coordenada: pinDoCadastro,
        statusMapeamento: pinDoCadastro ? 'geocodificado' : 'nao_mapeado',
        trilhaAtivaId: null,
        mapeadoPor: null,
        mapeadoEm: null,
        fotoReferenciaPath: null,
        observacoes: referencia,
        enderecoEmRevisao: null,
        papel: linha.papel,
        // Só linha de rota estabelece o endereço de ENTREGA (a de retirada traz
        // o do cadastro): a primeira de rota que vier depois ainda o grava.
        enderecoDe: linhaDeRota ? linha.emitidoEm || null : null,
        // Só na CRIAÇÃO: o cliente que o Admin Estoque já completou (ou
        // dispensou) não volta para a lista no romaneio seguinte.
        ...(linha.foraDoCadastro ? { completarDados: true } : {}),
      };
      if (pinDoCadastro) pinsDoCadastro += 1;
      escritasDeCliente.set(linha.pessoa, { dados: cliente, merge: false });
    } else {
      // Mudança de endereço com ponto estabelecido (seção 8.3): o ponto foi
      // fixado para o endereço ANTIGO e pode não valer mais — o Admin Estoque
      // confirma. Revisão já aberta prevalece (o "antes" é o da primeira).
      //
      // SÓ linha de ROTA mexe no endereço. A de retirada carrega o endereço do
      // CADASTRO, que legitimamente diverge do de entrega em parte da base (42
      // casos no ciclo 11): deixá-la escrever fazia o cliente que alterna
      // rota/retirada trocar de endereço a cada remessa — e, tendo pin, cada
      // troca abria uma revisão falsa que TRAVAVA o pedido seguinte na aba
      // Decisões por uma mudança que nunca existiu.
      //
      // Nem a linha "Entregue" do ERP: ela não vai para o caminhão por padrão,
      // e abria uma revisão CALADA (sem alerta, sem cartão), deixando o pedido
      // pronto anterior com o pin velho e o texto do endereço novo.
      //
      // E só o endereço MAIS NOVO: com planilhas soltas fora de ordem, a mais
      // velha processada por último fazia o endereço regredir.
      const maisNova = enderecoEhMaisNovo(linha.emitidoEm, existente.enderecoDe);
      const atualizaEndereco = linhaDeRota && !linha.entregueNoErp && maisNova;
      const mudouDeLugar =
        atualizaEndereco &&
        existente.coordenada !== null &&
        enderecosDivergem(existente.enderecoFiscal, endereco);
      const revisao = existente.enderecoEmRevisao ?? (mudouDeLugar ? existente.enderecoFiscal : null);
      enderecoAnterior = revisao;

      const campos: Partial<Cliente> = {};
      // Nome com documento (CPF, e-mail) não vai por cima do nome bom que o
      // cliente já tinha; o que já estava gravado como documento é trocado.
      if (!nomeEhDocumento) campos.nome = linha.nome;
      else if (nomeComDocumento(existente.nome)) campos.nome = nome;
      // Telefone: só PREENCHE quem não tem. A coluna Telefone da planilha é o
      // residencial primeiro (nem sempre o celular, nem sempre mais novo): por
      // cima do que o cliente tinha, trocava celular por fixo e desfazia o
      // número que o Admin corrigiu. Também não repõe o que o Admin APAGOU, e
      // só vai na gravação quando muda — mandar sempre o lido no início da
      // remessa desfazia o telefone salvo com a importação rodando.
      if (telefone && !existente.telefone && !existente.telefoneApagado) campos.telefone = telefone;
      if (atualizaEndereco) {
        campos.enderecoFiscal = endereco;
        campos.enderecoEmRevisao = revisao;
        if (linha.emitidoEm) campos.enderecoDe = linha.emitidoEm;
      }
      if (linha.papel && linha.papel !== existente.papel) campos.papel = linha.papel;
      // Pin do cadastro só entra em quem AINDA não tem ponto: nunca por cima do
      // pin que o motorista confirmou em campo.
      //
      // Nem o ponto que o Admin Estoque DESCARTOU ("refazer ponto"/"remapear"):
      // o mesmo GPS errado do cadastro voltava na planilha do dia seguinte.
      const descartado =
        pinDoCadastro !== null &&
        existente.pontoDescartado != null &&
        chaveDePonto(existente.pontoDescartado) === chaveDePonto(pinDoCadastro);
      // O pin e a referência desta linha são do endereço DELA: se o cliente
      // ficou com outro (a linha é de uma folha mais velha, ou de retirada),
      // não servem — o cliente ficava "RUA A" com o GPS do sítio, como ponto
      // exato, e o pedido saía pronto para a porta errada.
      const doMesmoLugar = !enderecosDivergem(campos.enderecoFiscal ?? existente.enderecoFiscal, endereco);
      const ponto: Partial<Cliente> = {};
      if (doMesmoLugar && !existente.coordenada && pinDoCadastro && !descartado) {
        ponto.coordenada = pinDoCadastro;
        ponto.statusMapeamento = 'geocodificado';
        pinsDoCadastro += 1;
      }
      // Referência alimenta o dossiê, mas NUNCA por cima do que o motorista
      // escreveu: o conhecimento de quem foi lá vale mais que o cadastro.
      if (doMesmoLugar && referencia && !existente.observacoes) campos.observacoes = referencia;

      cliente = { ...existente, ...campos, ...ponto };
      // Cliente que NASCEU nesta remessa continua com a escrita completa: só
      // acumula os campos por cima, sem virar `merge` de um doc que ainda não
      // existe no banco.
      const anterior = escritasDeCliente.get(linha.pessoa);
      const nasceuNestaRemessa = anterior !== undefined && !anterior.merge;
      // O PONTO de quem já estava no banco vai por gravação condicional, nunca
      // no merge: a decisão saiu da leitura do início da remessa, e um pin que
      // o motorista confirmasse nesse meio era trocado pelo GPS do cadastro —
      // o cliente ficava `geocodificado`, com `mapeadoPor` do motorista.
      //
      // E vai JUNTO com o endereço desta linha, a que ele pertence: a condicional
      // é gravada antes do lote, e se o lote falhasse depois sobrava o pin do
      // endereço novo no endereço velho — a reimportação via "cliente com ponto
      // + endereço diferente" e abria uma revisão falsa na aba Decisões.
      if (!nasceuNestaRemessa && ponto.coordenada) {
        const doLugar: Partial<Cliente> = {};
        if (campos.enderecoFiscal) {
          doLugar.enderecoFiscal = campos.enderecoFiscal;
          doLugar.enderecoEmRevisao = campos.enderecoEmRevisao ?? null;
          if (campos.enderecoDe) doLugar.enderecoDe = campos.enderecoDe;
        }
        pontosCondicionais.set(linha.pessoa, { seStatus: ['nao_mapeado'], dados: { ...doLugar, ...ponto } });
      }
      const paraGravar = nasceuNestaRemessa ? { ...campos, ...ponto } : campos;
      escritasDeCliente.set(linha.pessoa, {
        dados: anterior ? { ...anterior.dados, ...paraGravar } : paraGravar,
        merge: anterior ? anterior.merge : true,
      });
    }
    clientes.set(linha.pessoa, cliente);

    // "No endereço de entrega" que o ERP JÁ DÁ COMO ENTREGUE fica fora da
    // montagem, numa lista de onde o Admin Estoque libera o que não foi (ver
    // `liberacao.ts`). Entrava pronto para rota: no ciclo 11 eram 756 dos 1060.
    // Mas o ERP marca entregue sozinho depois de 6 dias, então não dá para
    // tratar como entregue de verdade — por isso status próprio, e não
    // `entregue`, que é o que a rota daqui confirmou e não se desfaz.
    const status: StatusPedido =
      linhaDeRota && linha.entregueNoErp
        ? 'entregue_no_erp'
        : statusDaLinha(linha, cliente, enderecoAnterior);
    if (status === 'pendente_de_mapeamento' && !cliente.coordenada) aGeocodificar += 1;
    if (status === 'pendente_de_decisao' && enderecoAnterior && !revisaoAlertada.has(linha.pessoa)) {
      revisaoAlertada.add(linha.pessoa);
      relatorio.alertas.push({
        clienteId: linha.pessoa,
        nome,
        mensagem:
          'Endereço do cadastro mudou — confirme na aba Decisões se o ponto atual ainda vale.',
      });
    }
    // Avisa, não bloqueia: o pedido entrou; quem corrige o nome é o ERP.
    if (nomeEhDocumento && !nomeAlertado.has(linha.pessoa)) {
      nomeAlertado.add(linha.pessoa);
      relatorio.alertas.push({
        clienteId: linha.pessoa,
        nome,
        mensagem:
          'O nome desta revendedora no ERP é um documento (CPF/CNPJ) ou e-mail — não foi gravado. O pedido entrou; corrija o cadastro no ERP.',
      });
    }

    escritasDePedido.push({
      colecao: 'pedidos',
      id: linha.codigoPedido,
      dados: {
        numeroNota: linha.notaFiscal,
        serie: cd?.serie ?? 0,
        numeroPedido: linha.codigoPedido,
        lote: linha.lote,
        clienteId: linha.pessoa,
        emitidoEm: linha.emitidoEm,
        itens: [],
        valorTotal: linha.valor,
        volumes: linha.volumes,
        pesoBrutoKg: linha.pesoBrutoKg,
        quantidadeMateriais: linha.quantidadeMateriais,
        status,
        rotaId: null,
        xmlStoragePath: null,
        modoEntrega: linha.tipoEntrega,
        cdId: cd?.cdId ?? null,
        // A aba Decisões desenha o cartão — e a resposta acha o pedido — por
        // este campo, como no fluxo do XML. Sem ele, o pedido da planilha com
        // endereço em revisão ficava preso numa decisão que nenhuma tela mostrava.
        ...(status === 'pendente_de_decisao' && enderecoAnterior ? { enderecoAnterior } : {}),
        // Retirada não grava lugar no cliente, mas guarda o GPS do cadastro:
        // se for liberada para a rota, o ponto vem daqui (ver `liberacao.ts`).
        ...(!linhaDeRota && gpsDoCadastroNaRetirada
          ? { pinDoCadastro: gpsDoCadastroNaRetirada, pinDoCadastroDe: endereco }
          : {}),
        // Também na retirada: a lista de liberação mostra o que o ERP afirma.
        ...(linha.entregueNoErp ? { entregueNoErp: { data: linha.dataEntrega } } : {}),
        ...(linha.romaneio ? { romaneio: linha.romaneio } : {}),
        ...(linha.digitado ? { digitado: linha.digitado } : {}),
        ...(linha.codigoExterno ? { codigoExterno: linha.codigoExterno } : {}),
      },
    });
    relatorio.importados += 1;

    if (status === 'retirada') relatorio.retiradas = (relatorio.retiradas ?? 0) + 1;
    else if (status === 'entregue_no_erp') relatorio.jaEntregues = (relatorio.jaEntregues ?? 0) + 1;
    else if (status === 'pronto_para_rota') relatorio.prontosParaRota += 1;
    else if (status === 'pendente_de_decisao') relatorio.pendentesDeDecisao += 1;
    else relatorio.pendentesDeMapeamento += 1;

    // Peso zerado só importa para quem VAI NO CAMINHÃO (mesma régua do XML).
    if (status !== 'entregue_no_erp' && linhaDeRota && linha.volumes <= 0 && linha.pesoBrutoKg <= 0) {
      relatorio.semCarga += 1;
    }
  }

  // Ponto "exato" dividido com outro cliente de endereço diferente é o centro
  // da cidade/rua, não a porta (ver `pontoRepetido.ts`): vira aproximado, e o
  // PDF passa a pedir "confirme o local". Roda sobre TODOS os clientes, os de
  // importações anteriores também — é assim que os que já estão no banco se
  // corrigem. Pin confirmado em campo (`mapeado`) nunca é tocado.
  const repetidos = pontosRepetidos([...clientes].map(([id, c]) => ({ ...c, id })));
  let rebaixados = 0;
  for (const id of repetidos) {
    const c = clientes.get(id)!;
    if (c.statusMapeamento !== 'geocodificado') continue;
    clientes.set(id, { ...c, statusMapeamento: 'aproximado' });
    const anterior = escritasDeCliente.get(id);
    if (anterior && !anterior.merge) {
      // Nasceu nesta remessa: vai na escrita completa, ninguém o mapeou ainda.
      anterior.dados = { ...anterior.dados, statusMapeamento: 'aproximado' };
    } else {
      // Já estava no banco: condicional, pela mesma razão do pin do cadastro —
      // o motorista pode ter confirmado o ponto no meio, e `mapeado` virava
      // `aproximado` (o app voltava a pedir o mapeamento de quem já foi mapeado).
      const doPin = pontosCondicionais.get(id);
      if (doPin) doPin.dados = { ...doPin.dados, statusMapeamento: 'aproximado' };
      else pontosCondicionais.set(id, { seStatus: ['geocodificado'], dados: { statusMapeamento: 'aproximado' } });
    }
    rebaixados += 1;
  }
  if (rebaixados > 0) {
    relatorio.alertas.push({
      clienteId: '',
      nome: 'Ponto repetido',
      mensagem: `${rebaixados} cliente(s) estavam com o MESMO ponto de outro endereço (é o centro da cidade ou da rua, não a porta) — passaram a "aproximado", e o PDF pede para confirmar o local.`,
    });
  }

  // O ponto de quem JÁ estava no banco (pin do cadastro, rebaixamento) vai
  // ANTES do lote, e só se o cliente ainda está como foi lido (pulado = o
  // motorista confirmou o ponto no meio, e esse vale mais). A ordem importa:
  // o pedido sai `pronto_para_rota` contando com esse pin, e gravado depois,
  // uma falha aqui deixava o pedido pronto de um cliente sem coordenada — a
  // reimportação o via como repetido e o "Localizar" não o pegava (não estava
  // pendente). No sentido inverso, pin gravado e lote falhando, sobra só um
  // ponto certo (com o endereço dele) num cliente cujos pedidos não entraram;
  // a reimportação os grava normalmente.
  //
  // É seguro: só cobre clientes que já existem, e o merge do lote não leva
  // coordenada nem status para desfazer o que entrou aqui.
  await repo.atualizarClientesSe([...pontosCondicionais].map(([id, p]) => ({ id, ...p })));
  await repo.gravarEmLote([
    ...[...escritasDeCliente]
      // Merge vazio (o nome com documento não foi por cima, nada mais mudou)
      // não tem o que gravar.
      .filter(([, e]) => !e.merge || Object.keys(e.dados).length > 0)
      .map(([id, e]) => ({
        colecao: 'clientes' as const,
        id,
        dados: e.dados,
        merge: e.merge,
      })),
    ...escritasDePedido,
  ]);

  if (romaneioDosRepetidos.size > 0) {
    const semNumero = (await repo.pedidosPorIds([...romaneioDosRepetidos.keys()])).filter((p) => !p.romaneio);
    await repo.anotarRomaneio(semNumero.map(({ id }) => ({ id, romaneio: romaneioDosRepetidos.get(id)! })));
  }

  // Um a um e depois das gravações: são poucos por remessa (9 no ciclo 11
  // inteiro), e cada um pode mexer numa rota — o mesmo caminho do botão Apagar.
  const deOutroCd = new Set<LinhaPlanilha>();
  for (const { linha, id } of canceladosJaImportados) {
    // A planilha o põe neste CD, mas aqui ele está no outro: a conta de um CD
    // não apaga pedido do outro. Nem o marca como cancelado — marcado, a
    // importação seguinte da conta geral o pularia, e ele nunca sairia.
    if (opcoes.cdPermitido) {
      const pedido = await repo.obterPedido(id);
      if (pedido && pedido.cdId !== opcoes.cdPermitido) {
        deOutroCd.add(linha);
        relatorio.alertas.push({
          clienteId: '',
          nome: `Pedido ${linha.codigoPedido}`,
          mensagem: 'cancelado no ERP, mas no sistema está em outro CD — não foi apagado. Peça a quem usa a conta geral para conferir.',
        });
        continue;
      }
    }
    const resultado = await apagarCancelado(repo, linha, id);
    if (resultado.apagado) {
      relatorio.canceladasApagadas = (relatorio.canceladasApagadas ?? 0) + 1;
    }
    relatorio.alertas.push({ clienteId: linha.pessoa, nome: nomeExibivel(linha), mensagem: resultado.mensagem });
  }
  // A marca vem DEPOIS de apagar: se a importação cair no meio, a próxima
  // planilha ainda encontra o pedido e o apaga — marcado antes, ele ficaria.
  const registradoEm = new Date().toISOString();
  // O pedido do site fica marcado pelos DOIS códigos: só pelo da planilha, o
  // mesmo pacote reenviado pelo romaneio ("NNN-1") voltava depois de apagado.
  await repo.registrarCancelados(
    canceladosNovos.filter((l) => !deOutroCd.has(l)).flatMap((l) =>
      [l.codigoPedido, ...(l.codigoExterno ? [l.codigoExterno] : [])].map((id) => ({
        id,
        dados: { notaFiscal: l.notaFiscal, clienteId: l.pessoa, registradoEm },
      })),
    ),
  );

  if (pinsDoCadastro > 0) {
    relatorio.alertas.push({
      clienteId: '',
      nome: 'Pin do cadastro',
      mensagem: `${pinsDoCadastro} cliente(s) tinham coordenada GPS digitada no cadastro do ERP — viraram pin exato, sem geocodificar nem mapear em campo.`,
    });
  }
  if (aGeocodificar > 0) {
    relatorio.alertas.push({
      clienteId: '',
      nome: 'Endereços a localizar',
      mensagem: `${aGeocodificar} entrega(s) ainda sem ponto no mapa. Use o botão "Localizar endereços", acima do relatório — a busca é paga e roda em lotes, por isso não vai junto com a importação.`,
    });
  }
}

/**
 * Pedido CANCELADO no ERP depois de importado: sai sozinho, e o relatório diz
 * que saiu. Antes era só um alerta mandando apagar pela aba Pedidos — e até
 * alguém fazer isso, o pedido seguia na montagem, podendo entrar numa rota e
 * ir no caminhão. O usuário pediu (17/10/2026): "se o pedido está cancelado,
 * deixe um alerta nele dizendo que está cancelado e elimine".
 *
 * O caminho é o do botão Apagar (`removerPedido`), que tira a parada da rota
 * junto. O que já foi entregue ou teve insucesso NÃO se apaga — é histórico da
 * operação, e um cancelamento depois da entrega é coisa para conferir com o ERP,
 * não para sumir em silêncio.
 */
async function apagarCancelado(
  repo: Repositorio,
  linha: LinhaPlanilha,
  id: string,
): Promise<{ apagado: boolean; mensagem: string }> {
  const quem = `Pedido ${linha.codigoPedido} (nota ${linha.notaFiscal}) foi CANCELADO no ERP`;
  const pedido = await repo.obterPedido(id);
  if (!pedido) return { apagado: false, mensagem: `${quem} — já não estava no sistema.` };

  const rota = pedido.status === 'em_rota' && pedido.rotaId ? await repo.obterRota(pedido.rotaId) : null;
  // O motivo fica gravado na ROTA que sobra: o alerta da importação aparece uma
  // vez só, e com o motorista no papel o cancelado podia ser entregue.
  const r = await removerPedido(repo, id, { motivo: 'cancelado no ERP' });
  if (!r.ok) {
    return { apagado: false, mensagem: `${quem}, mas NÃO foi apagado: ${r.erro}. Confira com o ERP.` };
  }
  if (!rota) return { apagado: true, mensagem: `${quem} — apagado automaticamente.` };

  // Saiu de uma rota: o PDF dela pode já estar no caminhão, com a parada lá.
  const dia = formatarDia(rota.data);
  const desfeita = r.rotaApagada ? ', que só tinha ele e foi desfeita' : '';
  return {
    apagado: true,
    mensagem:
      `${quem} — apagado e tirado da rota ${rota.id} de ${dia}${desfeita}. ` +
      'Se o PDF dessa rota já foi impresso, avise o motorista para NÃO entregar.',
  };
}

/**
 * O nome que pode ser gravado e mostrado. Com CPF ou e-mail no lugar do nome
 * (`nomeComDocumento`, a regra do cadastro), o documento não sai daqui: o
 * cliente fica com um marcador que diz o que fazer e por qual código procurar.
 */
function nomeExibivel(linha: LinhaPlanilha): string {
  if (!nomeComDocumento(linha.nome)) return linha.nome;
  return /^\d{1,20}$/.test(linha.pessoa) ? `SEM NOME NO ERP (cód. ${linha.pessoa})` : 'SEM NOME NO ERP';
}

/**
 * Status do pedido SEM tocar a rede. Retirada não precisa de ponto (ninguém
 * vai lá); rota depende do cliente já ter coordenada — quem não tem espera o
 * passo de localização, que é separado justamente por ser pago e lento.
 */
function statusDaLinha(
  linha: LinhaPlanilha,
  cliente: Cliente,
  enderecoAnterior: Cliente['enderecoFiscal'] | null,
): StatusPedido {
  if (linha.tipoEntrega === 'retirada') return 'retirada';
  if (enderecoAnterior) return 'pendente_de_decisao';
  if (cliente.coordenada) return 'pronto_para_rota';
  return 'pendente_de_mapeamento';
}

/** Endereço rural é o caso que a geocodificação mais erra — exposto para o
 * passo de localização decidir o que vale a pena tentar. */
export { ehEnderecoRural };
