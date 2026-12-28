import { useEffect, useMemo, useRef, useState } from 'react';
import {
  distanciaEmMetros,
  formatarHoraCurta,
  linkLigacao,
  linkWhatsApp,
  mensagemDeRecibo,
  notaDaChaveDeAcesso,
  mensagemDeRota,
  mesclarParametrosAviso,
  formatarCarga,
  mesclarParametrosTrilha,
  itensConhecidos,
  paradaPrecisaMapear,
  quantidadeDeItens,
  telefoneDaParada,
  pontoDaParada,
  podeTerWhatsApp,
  decidirLocalDaEntrega,
  localConfirmado,
  leituraParaOLocal,
  modoSugerido,
  LIMIAR_ENDERECO_DESATUALIZADO_M,
  type GeoPonto,
  type ItemPedido,
  type LeituraDoLocal,
  type ModoDaRota,
  type ResultadoEntrega,
  type UltimaMarcacao,
} from '@rota/shared';
import { Mapa } from './Mapa';
import { LimiteDeErro } from './LimiteDeErro';
import { Login } from './Login';
import { Navegacao } from './Navegacao';
import { DossieLocal, FotoReferencia } from './DossieLocal';
import { ChecklistVeicular } from './ChecklistVeicular';
import { Comprovante } from './Comprovante';
import { useAutenticacao } from './useAutenticacao';
import { useAtualizacao } from './useAtualizacao';
import { useRotaDoDia } from './useRotaDoDia';
import { useClientesDaRota } from './useClientesDaRota';
import { useConfigGeral } from './useConfigGeral';
import { useMapaOffline } from './useMapaOffline';
import { estiloMapa, type Tema } from './estiloMapa';
import { tipoDeRede } from './mapaOffline';
import {
  aoFalharSincronizacao,
  conferirConfirmacoesEnviadas,
  efetivasDaRota,
  fecharRota,
  leituraAtual,
  novoIdDeEntrega,
  posicaoDaLeitura,
  reabrirRota,
  registrarAviso,
  registrarRecibo,
  registrarResultado,
} from './servicoEntrega';
import {
  AVISO_ROTA_FECHADA,
  paradasPorResolver,
  rotaAceitaConfirmacao,
  separarRotas,
  type AbaRota,
} from './rotaAtiva';
import { confirmarPin, dispararProcessamento, ordemSugerida, reconciliarRota } from './servicoMapeamento';
import {
  buscarParadas,
  gravarModo,
  gravarRotaEscolhida,
  gravarUltimaMarcacao,
  lerModo,
  lerRotaEscolhida,
  lerUltimaMarcacao,
  maisRecente,
} from './modoRota';
import { outrasNotasDaCliente } from './mesmaCliente';
import { pedirFotoDaFachada } from './fachada';
import {
  apagarFachadaPendente,
  gravarFachadaPendente,
  lerFachadaPendente,
  textoDaRetomada,
} from './fachadaPendente';
import { filaDeFotosAtual, textoDaFila, textoDoErroAoGuardar, useFilaDeFotos } from './filaDeFotos';
import { BotoesDeFoto } from './BotoesDeFoto';
import {
  descartarComprovanteGuardado,
  enfileirarFoto,
  guardarComprovante,
  processarFilaComprovantes,
  processarFilaFotos,
  redimensionarFoto,
} from './servicoFotos';
import { comPrazo, fecharSeForDaParada, posicaoParaRegistro, PRAZO_FOTO_MS } from './registroEntrega';
import {
  depoisDaReconciliacao,
  juntarFalha,
  pedeReconciliacao,
  textoDaFalha,
  type FalhaDeSincronizacao,
} from './falhaSync';
import { useCacheEmMemoria } from './cacheOffline';
import { usePosicao, type LeituraGps } from './usePosicao';
import { useCompartilharPosicao } from './useCompartilharPosicao';
import { aplicarOrdemSugerida, ordemIncerta, ordenarPorProximidade } from './proximidade';
import { formatarDistancia } from './formato';

/**
 * Parada como a tela do motorista precisa dela: a ParadaRota da rota publicada
 * achatada com o que vem do dossiê do cliente.
 *
 * Não existe mais modo de demonstração. Ele foi útil na Fase 0, antes de haver
 * rota real; com o sistema em operação, mostrar três clientes inventados quando
 * não há rota publicada é pior que mostrar nada — o motorista não tem como
 * saber, olhando a tela, que aquilo não é entrega de verdade.
 */
interface ParadaTela {
  ordem: number;
  cliente: string;
  endereco: string;
  telefone: string;
  /** Null = exceção: pedido sem ponto no mapa, confirmado na porta. */
  coordenada: GeoPonto | null;
  /** Pedido sem ponto (exceção do PDF): sem navegação, sem mapa — e é a
   * cliente que MAIS precisa que o motorista marque o local. */
  excecao: boolean;
  /** O número do papel: "PARADA 07" ou "E2". */
  rotulo: string;
  /** Local confirmado em campo — o único que é verdade (`localDaCliente.ts`). */
  localConfirmado: boolean;
  /** Entrega no local escolhido pelo escritório (8.4), não na casa dela. */
  entregaEmOutroLocal: boolean;
  /** Null = o pedido não diz quantos itens leva (romaneio do Boticário). */
  itens: number | null;
  volumes: number;
  pesoKg: number;
  status: 'pendente' | 'entregue' | 'trilha' | 'insucesso';
  observacao?: string;
  fotoPath?: string;
  pedidoId?: string;
  clienteId?: string;
  /** Minutos de direção acumulados desde o CD, calculados na publicação. */
  etaMin?: number;
  avisadoEm?: string | null;
  reciboEnviadoEm?: string | null;
  recebidoPor?: string | null;
  confirmadaEm?: string | null;
  /** Para o recibo: nº do pedido, nº da nota e a lista do que foi entregue. */
  numeroPedido?: string | null;
  numeroNota?: number;
  itensNota: ItemPedido[];
}

/** O que a última entrega ensinou ao app — fica na tela até ele dispensar. */
type AvisoLocal =
  | { tipo: 'marcado'; nome: string; precisaoM: number | null; distanciaDoEnderecoM: number | null }
  | { tipo: 'divergente'; nome: string; distanciaM: number }
  | { tipo: 'sem-gps'; nome: string };

const ICONE_STATUS: Record<ParadaTela['status'], string> = {
  pendente: '●',
  entregue: '✔',
  trilha: '▲',
  insucesso: '✖',
};

const TEXTO_STATUS: Record<ParadaTela['status'], string> = {
  pendente: 'A entregar',
  entregue: 'Entregue',
  trilha: 'Mapear no local',
  insucesso: 'Insucesso',
};

type Filtro = 'todas' | 'a_entregar' | 'entregues' | 'insucessos' | 'rural' | 'urbana';

const ABAS_FILTRO: Array<{ id: Filtro; rotulo: string }> = [
  { id: 'todas', rotulo: 'Todas' },
  { id: 'a_entregar', rotulo: 'A entregar' },
  { id: 'rural', rotulo: 'Rural' },
  { id: 'urbana', rotulo: 'Urbana' },
  { id: 'entregues', rotulo: 'Entregues' },
  { id: 'insucessos', rotulo: 'Insucessos' },
];

/** Quais status de parada compõem cada filtro (rural = as de "navegar e mapear"). */
const STATUS_DO_FILTRO: Record<Exclude<Filtro, 'todas'>, ParadaTela['status'][]> = {
  a_entregar: ['pendente', 'trilha'],
  entregues: ['entregue'],
  insucessos: ['insucesso'],
  rural: ['trilha'],
  urbana: ['pendente'],
};

const MOTIVOS_INSUCESSO: Array<{ resultado: ResultadoEntrega; rotulo: string }> = [
  { resultado: 'ausente', rotulo: 'Ausente' },
  { resultado: 'nao_localizado', rotulo: 'Não localizado' },
  { resultado: 'recusa', rotulo: 'Recusa' },
];

/** ISO → `08h15`, para o motorista ver de relance quando avisou o cliente.
 * Data torta vira traço: "NaNhNaN" na porta do cliente não ajuda ninguém. */
const horaCurta = formatarHoraCurta;

/** `20260723` → `23/07/2026` — a versão do mapa é a data do extrato OSM. */
function versaoLegivel(versao: string): string {
  return `${versao.slice(6, 8)}/${versao.slice(4, 6)}/${versao.slice(0, 4)}`;
}

export function App() {
  const [tema, setTema] = useState<Tema>('galpao');
  const atualizacao = useAtualizacao();
  const { usuario, carregando, entrar, sair } = useAutenticacao();
  const { rotas, rota: rotaPadrao } = useRotaDoDia(usuario?.uid ?? null);
  /** Aba de rotas e rota escolhida à mão; null = a que abre sozinha. */
  const [abaRota, setAbaRota] = useState<AbaRota>(() => lerRotaEscolhida().aba);
  const [rotaEscolhidaId, setRotaEscolhidaId] = useState<string | null>(() => lerRotaEscolhida().id);
  useEffect(() => gravarRotaEscolhida(rotaEscolhidaId, abaRota), [rotaEscolhidaId, abaRota]);
  const listas = useMemo(() => separarRotas(rotas), [rotas]);

  /**
   * A rota na tela. A escolha à mão só vale se pertencer à ABA ABERTA — senão
   * abrir "Fechadas" mostraria a rota aberta que estava selecionada. Sem
   * escolha válida, cai na primeira da aba (nas abertas, na automática, que é a
   * regra testada em rotaAtiva.ts).
   */
  const rota = useMemo(() => {
    const escolhida = rotas.find((r) => r.id === rotaEscolhidaId);
    const daAba = listas[abaRota];
    if (escolhida && daAba.some((r) => r.id === escolhida.id)) return escolhida;
    // `rotaPadrao` só serve à aba ABERTAS, e só se ela própria estiver aberta:
    // sem nenhuma rota ativa, `escolherRotaAtiva` devolve a concluída mais
    // recente (de propósito — é o resumo do dia). Usá-la aqui mostraria uma rota
    // FECHADA embaixo do aviso "nenhuma rota aberta agora".
    if (abaRota === 'abertas' && rotaPadrao && daAba.some((r) => r.id === rotaPadrao.id)) {
      return rotaPadrao;
    }
    return daAba[0] ?? null;
  }, [rotas, rotaEscolhidaId, rotaPadrao, listas, abaRota]);
  const rotaFechada = rota?.status === 'concluida';
  /** A rota de AGORA, para quem grava depois de um `await` (o GPS da guarda de
   * distância leva até 8 s): gravar com a cópia de antes desfazia a
   * confirmação feita no meio — duas clientes no mesmo endereço. */
  const rotaAtualRef = useRef(rota);
  rotaAtualRef.current = rota;

  // A rota que está na tela FICA na tela: a rota publicada mais nova (ainda não
  // iniciada) tomava a tela sozinha, desmontando a navegação e o comprovante
  // pela metade. Nada troca de rota sozinho no meio do trabalho — a outra
  // aparece no seletor de rotas, para ele abrir quando quiser.
  useEffect(() => {
    if (abaRota === 'abertas' && !rotaEscolhidaId && rota) setRotaEscolhidaId(rota.id);
  }, [abaRota, rotaEscolhidaId, rota]);
  // E a que ele acabou de concluir continua na tela (aba Fechadas), com o botão
  // de recibo da última cliente — antes ela sumia e a tela pulava de rota.
  useEffect(() => {
    if (abaRota !== 'abertas' || !rotaEscolhidaId) return;
    if (rotas.find((r) => r.id === rotaEscolhidaId)?.status === 'concluida') setAbaRota('fechadas');
  }, [rotas, rotaEscolhidaId, abaRota]);

  /**
   * Escritas recusadas pelo servidor (ver `aoFalharSincronizacao`). A faixa só
   * sai quando a conferência APLICOU algo ou quando o motorista dispensa —
   * sumir porque o servidor respondeu "nada a aplicar" escondia justamente o
   * registro que não existe.
   */
  const [falhasSync, setFalhasSync] = useState<FalhaDeSincronizacao[]>([]);
  useEffect(
    () =>
      aoFalharSincronizacao((falha) => {
        setFalhasSync((atuais) => juntarFalha(atuais, falha));
        if (!pedeReconciliacao(falha.tipo)) return;
        // O registro de entrega vai à parte do lote; por ele o servidor
        // devolve a confirmação à rota.
        const tentar = () =>
          reconciliarRota(falha.rotaId)
            .then((aplicadas) =>
              setFalhasSync((atuais) => depoisDaReconciliacao(atuais, falha.rotaId, aplicadas)),
            )
            .catch(() => undefined);
        if (navigator.onLine) void tentar();
        else window.addEventListener('online', () => void tentar(), { once: true });
      }),
    [],
  );
  // Recusa de escrita feita por uma página que já morreu (o Android a mata ao
  // abrir o WhatsApp do recibo): confere na abertura e a cada volta da rede.
  // O que achar chega pelo mesmo ouvinte acima. Depois dele: o ouvinte já
  // está inscrito quando a primeira conferência termina.
  useEffect(() => {
    const conferir = () => void conferirConfirmacoesEnviadas();
    conferir();
    window.addEventListener('online', conferir);
    return () => window.removeEventListener('online', conferir);
  }, []);
  /** A foto do comprovante não foi guardada e a entrega seguiu sem ela. */
  const [fotoNaoGuardada, setFotoNaoGuardada] = useState(false);
  /** O Firestore caiu para cache em memória (ver `cacheOffline.ts`). */
  const cacheEmMemoria = useCacheEmMemoria();
  const dossies = useClientesDaRota(rota);
  const config = useConfigGeral(usuario?.uid ?? null);
  const mapaOffline = useMapaOffline(config);
  const estilo = useMemo(
    () => estiloMapa(tema, mapaOffline.urlFonte),
    [tema, mapaOffline.urlFonte],
  );
  // Parâmetros de trilha: padrões mesclados com os overrides de config/geral —
  // o Admin Estoque ajusta filtros de GPS/handoff sem novo deploy (seção 11).
  const parametrosTrilha = useMemo(() => mesclarParametrosTrilha(config?.trilha), [config?.trilha]);
  // Redação e ritmo do aviso ao cliente — também ajustáveis sem deploy.
  const parametrosAviso = useMemo(() => mesclarParametrosAviso(config?.aviso), [config?.aviso]);

  // Alternância Galpão/Pátio em um toque no topo da tela (seção 14.2).
  useEffect(() => {
    document.documentElement.dataset.tema = tema;
  }, [tema]);

  // O que ficou pendente offline (trilhas por processar, fotos do dossiê e
  // COMPROVANTES de entrega) é retomado em toda abertura logada e sempre que a
  // rede volta. A fila de comprovantes tem de estar aqui: sem isto, um
  // comprovante tirado sem sinal só subiria se o motorista tirasse OUTRO
  // depois — e ficaria parado no aparelho para sempre se ele não tirasse.
  useEffect(() => {
    if (!usuario) return;
    const retomar = () => {
      dispararProcessamento();
      void processarFilaFotos();
      void processarFilaComprovantes();
    };
    // Voltar ao app também tenta: com sinal fraco o envio falha sem que a rede
    // "caia", o `online` nunca dispara, e a foto só subia ao reabrir o app.
    const aoVoltar = () => {
      if (document.visibilityState !== 'visible' || filaDeFotosAtual().enviando) return;
      void processarFilaFotos();
      void processarFilaComprovantes();
    };
    retomar();
    window.addEventListener('online', retomar);
    document.addEventListener('visibilitychange', aoVoltar);
    return () => {
      window.removeEventListener('online', retomar);
      document.removeEventListener('visibilitychange', aoVoltar);
    };
  }, [usuario]);

  // CD de partida da rota publicada. Identidade presa ao id da rota: cada
  // snapshot renova o objeto `rota`, e um `cd` novo a cada confirmação
  // recriaria o mapa da visão geral.
  const cd = useMemo(
    () => (rota ? { nome: rota.origemNome, ...rota.origemCoordenada } : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rota?.id],
  );
  const paradas: ParadaTela[] = useMemo(
    () =>
      rota
        ? [
          ...rota.paradas.map((p, i) => {
            const cliente = dossies[p.clienteId]?.cliente ?? null;
            const ordem = p.numero ?? i + 1;
            return {
              // O número do PDF, gravado na publicação: a posição muda quando
              // um pedido cancelado sai do meio da rota.
              ordem,
              rotulo: `PARADA ${String(ordem).padStart(2, '0')}`,
              excecao: false,
              localConfirmado: localConfirmado(cliente?.statusMapeamento),
              entregaEmOutroLocal: p.entregaEmOutroLocal === true,
              cliente: p.nome,
              endereco: p.endereco,
              // O do cliente primeiro: o do romaneio sem telefone ganha um do
              // Admin Estoque depois que a rota já estava aqui.
              telefone: telefoneDaParada(p.telefone, cliente?.telefone) ?? '',
              coordenada: pontoDaParada(p, cliente),
              // `?? []` porque um único doc de rota sem `itens` derrubaria a
              // lista INTEIRA com um TypeError — falha desproporcional.
              // Pedido importado da planilha não tem a LISTA de itens — só a
              // quantidade física. Sem o fallback, a porta do cliente mostraria
              // "0 itens" com a caixa cheia.
              // Unidades, pela regra comum (`quantidadeDeItens`): contar linhas
              // da nota dava um número diferente do painel para a mesma entrega.
              // Romaneio não traz quantidade: "0 itens" na porta, com a caixa na
              // mão, era mentira — some em vez de dizer zero.
              itens: itensConhecidos(p) ? quantidadeDeItens(p) : null,
              itensNota: p.itens ?? [],
              numeroPedido: p.numeroPedido ?? null,
              numeroNota: p.numeroNota,
              volumes: p.volumes,
              pesoKg: p.pesoBrutoKg,
              status:
                p.status === 'entregue'
                  ? ('entregue' as const)
                  : p.status === 'insucesso'
                    ? ('insucesso' as const)
                    : // Destino sem ponto confiável (rural/aproximado) → 'trilha'
                      // (mapear em campo); geocodificado/mapeado é entrega normal.
                      paradaPrecisaMapear(p.precisaMapear, cliente?.statusMapeamento)
                      ? ('trilha' as const)
                      : ('pendente' as const),
              observacao: cliente?.observacoes || undefined,
              fotoPath: cliente?.fotoReferenciaPath ?? undefined,
              pedidoId: p.pedidoId,
              clienteId: p.clienteId,
              etaMin: p.etaMin,
              avisadoEm: p.avisadoEm ?? null,
              reciboEnviadoEm: p.reciboEnviadoEm ?? null,
              recebidoPor: p.recebidoPor ?? null,
              confirmadaEm: p.confirmadaEm ?? null,
            };
          }),
          // As exceções — pedidos sem ponto — entram como cartões no FIM (sem
          // mapa nem navegação). Antes ficavam numa lista à parte, "a baixa é no
          // escritório"; agora o motorista as confirma na porta e o app aprende
          // o local, que é exatamente o que falta a elas.
          ...(rota.excecoes ?? []).map((e, i) => {
            const cliente = dossies[e.clienteId]?.cliente ?? null;
            const numero = e.numero ?? i + 1;
            const confirmado = localConfirmado(cliente?.statusMapeamento);
            return {
              ordem: 1000 + numero,
              rotulo: `E${numero}`,
              excecao: true,
              localConfirmado: confirmado,
              entregaEmOutroLocal: e.entregaEmOutroLocal === true,
              cliente: e.nome,
              endereco: e.endereco,
              telefone: telefoneDaParada(e.telefone, cliente?.telefone) ?? '',
              coordenada: null,
              itens: itensConhecidos(e) ? quantidadeDeItens(e) : null,
              itensNota: e.itens ?? [],
              numeroPedido: e.numeroPedido ?? null,
              numeroNota: e.numeroNota,
              volumes: e.volumes,
              pesoKg: e.pesoBrutoKg,
              status:
                e.status === 'entregue'
                  ? ('entregue' as const)
                  : e.status === 'insucesso'
                    ? ('insucesso' as const)
                    : confirmado
                      ? ('pendente' as const)
                      : ('trilha' as const),
              observacao: cliente?.observacoes || undefined,
              fotoPath: cliente?.fotoReferenciaPath ?? undefined,
              pedidoId: e.pedidoId,
              clienteId: e.clienteId,
              avisadoEm: e.avisadoEm ?? null,
              reciboEnviadoEm: e.reciboEnviadoEm ?? null,
              recebidoPor: e.recebidoPor ?? null,
              confirmadaEm: e.confirmadaEm ?? null,
            };
          }),
        ]
        : [],
    [rota, dossies],
  );
  const [insucessoAberto, setInsucessoAberto] = useState<string | null>(null);
  /**
   * Parada cujo comprovante está sendo preenchido. Um passo antes de confirmar:
   * o nome de quem recebeu se pergunta NA PORTA, com a pessoa na frente — não
   * dá para lembrar depois, no caminhão.
   */
  const [comprovanteDe, setComprovanteDe] = useState<{
    pedidoId: string;
    resultado: ResultadoEntrega;
  } | null>(null);
  // Const local: o narrowing de `comprovanteDe` tem de sobreviver ao callback do
  // JSX, e variável de state não é narrowável dentro de closure.
  const comprovanteAtual = comprovanteDe;
  const [navegandoPara, setNavegandoPara] = useState<string | null>(null);
  const [dossieAberto, setDossieAberto] = useState<string | null>(null);
  const [filtro, setFiltro] = useState<Filtro>('todas');
  const [porProximidade, setPorProximidade] = useState(false);
  /** Parada cujo trecho está em foco no mapa (índice 0-based). */
  const [paradaFocada, setParadaFocada] = useState<number | null>(null);
  /** Ordem por estrada vinda da API (null = linha reta, o padrão offline). */
  const [ordemEstrada, setOrdemEstrada] = useState<string[] | null>(null);
  const [refinando, setRefinando] = useState(false);
  const [erroOrdem, setErroOrdem] = useState<string | null>(null);
  /** Busca da porta (rota própria): nome, nº do pedido, nº da parada, rua. */
  const [busca, setBusca] = useState('');
  /** O que a última entrega ensinou ao app — o motorista dispensa. */
  const [avisoLocal, setAvisoLocal] = useState<AvisoLocal | null>(null);
  /** Foto da fachada a pedir depois da entrega (`pedirFotoDaFachada`). */
  const [fachada, setFachada] = useState<{
    uid: string;
    clienteId: string;
    nome: string;
    estado: 'pedir' | 'guardando' | 'guardada' | 'erro';
    /** O que houve: a página morreu na câmera, ou o erro ao guardar. */
    aviso?: string | null;
  } | null>(() => {
    // O Android matou o app com a câmera aberta: o pedido volta com a tela.
    const p = lerFachadaPendente();
    return p && { uid: p.uid, clienteId: p.clienteId, nome: p.nome, estado: 'pedir', aviso: textoDaRetomada(p.fase) };
  });
  const filaDeFotos = useFilaDeFotos();
  /** A última cliente cujo local foi marcado neste aparelho (`decidirLocalDaEntrega`).
   * A memória é o reserva de quando o aparelho não guarda (ver `lerUltimaMarcacao`). */
  const ultimaMarcacaoRef = useRef<UltimaMarcacao | null>(null);
  /** O pedido de AGORA, para quem decide depois de esperar o GPS. */
  const fachadaRef = useRef(fachada);
  fachadaRef.current = fachada;

  /**
   * Rota PRÓPRIA ou AUTOMATIZADA, por rota. Sem escolha guardada, abre no modo
   * sugerido pela fração de locais confirmados — calculado UMA vez, quando os
   * dossiês chegam, e congelado: a fração sobe enquanto ele entrega, e a tela
   * não pode trocar de modo sozinha no meio do trabalho.
   */
  const [modos, setModos] = useState<Record<string, ModoDaRota>>({});
  const confirmadosNaRota = paradas.filter((p) => p.localConfirmado).length;
  const dossiesProntos =
    !!rota &&
    [...rota.paradas, ...(rota.excecoes ?? [])].every((p) => p.clienteId in dossies);
  useEffect(() => {
    if (!rota || modos[rota.id]) return;
    const guardado = lerModo(rota.id);
    if (guardado) {
      setModos((m) => ({ ...m, [rota.id]: guardado }));
      return;
    }
    if (!dossiesProntos) return;
    // Gravado, e não só no estado: o Android mata o PWA ao abrir o WhatsApp do
    // recibo, e na volta a fração recalculada (mais locais confirmados) podia
    // abrir a rota no OUTRO modo, no meio do trabalho.
    const sugerido = modoSugerido(confirmadosNaRota, paradas.length);
    gravarModo(rota.id, sugerido);
    setModos((m) => ({ ...m, [rota.id]: sugerido }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rota?.id, dossiesProntos]);
  const modo: ModoDaRota = (rota && modos[rota.id]) || 'propria';
  function escolherModo(novo: ModoDaRota) {
    if (!rota) return;
    setModos((m) => ({ ...m, [rota.id]: novo }));
    gravarModo(rota.id, novo);
    // A ordem por proximidade e o foco no mapa são da automatizada.
    setPorProximidade(false);
    setOrdemEstrada(null);
    setErroOrdem(null);
    setParadaFocada(null);
  }
  // Ordem, foco e busca são da rota que estava na tela. Trocando de rota (abas,
  // seletor), a ordem "por estrada" da outra não casava com nenhum id: a lista
  // saía na ordem publicada com o rótulo "Ordem por distância de estrada" e
  // "PRÓXIMA" numa parada a 100 km.
  useEffect(() => {
    setPorProximidade(false);
    setOrdemEstrada(null);
    setErroOrdem(null);
    setParadaFocada(null);
    setBusca('');
  }, [rota?.id]);

  /**
   * Fechar é decisão dele, a qualquer momento — mas com o número na frente:
   * "fechar com 4 por entregar" é uma escolha diferente de "fechar tudo feito",
   * e o aviso tem de dizer qual das duas ele está tomando.
   */
  function fechar() {
    if (!rota) return;
    // Exceções contam junto: o app as confirma na porta desde que o motorista
    // passou a ensinar o local de quem não tem ponto.
    const faltam = paradasPorResolver(rota);
    const texto =
      faltam > 0
        ? `Fechar a rota com ${faltam} entrega(s) POR FAZER?\n\n` +
          'Elas ficam sem registro de entrega e o Admin Estoque vai ter de resolver. ' +
          'A rota vai para o histórico — você pode reabrir depois, se foi engano.'
        : 'Fechar a rota? Tudo foi resolvido. Ela vai para o histórico, na aba Fechadas.';
    if (!window.confirm(texto)) return;
    fecharRota(rota);
    setAbaRota('fechadas');
    setRotaEscolhidaId(rota.id);
  }

  function reabrir() {
    if (!rota) return;
    if (!window.confirm('Reabrir esta rota e voltar a entregar?')) return;
    reabrirRota(rota);
    setAbaRota('abertas');
    setRotaEscolhidaId(rota.id);
  }

  /**
   * Guarda de distância (seção 11.9): confirmar a 3 km do ponto do cliente é,
   * quase sempre, parada errada ou esquecimento — e é exatamente o caso que
   * gera briga depois ("ausente" dado de longe). O mercado BLOQUEIA fora da
   * geofência; aqui só AVISA, por duas razões desta operação: o pin pode estar
   * errado (é ele que o motorista corrige em campo) e o app não pode travar
   * entrega quando o GPS falha — sem posição, segue sem pergunta.
   */
  const LIMIAR_GUARDA_M = 250;
  /**
   * Confirmações em andamento, por parada — o await do GPS (até 8 s) abre
   * janela para toque duplo. `cancelada` é o Voltar do comprovante nessa
   * janela: antes ele só fechava a tela, a recusa que o motorista registrava
   * em seguida era ignorada calada, e segundos depois gravava-se ENTREGUE no
   * registro imutável (e o local da cliente era marcado).
   */
  const confirmandoRef = useRef<Map<string, { cancelada: boolean; fim: Promise<void> }>>(new Map());
  function cancelarConfirmacao(pedidoId: string) {
    const emCurso = confirmandoRef.current.get(pedidoId);
    if (emCurso) emCurso.cancelada = true;
  }

  /**
   * Devolve SE o resultado foi registrado. O retorno existe para a navegação:
   * cancelar a guarda de distância tem de deixar o motorista ONDE ESTAVA, com
   * o comprovante preenchido — fechar a tela num cancelamento foi bug real.
   */
  async function resolver(
    pedidoId: string | undefined,
    resultado: ResultadoEntrega,
    comprovante: { recebidoPor?: string | null; foto?: Blob | null; marcarLocal?: boolean; juntas?: boolean } = {},
    leituraDaTela: LeituraGps | null = null,
  ): Promise<boolean> {
    if (!rota || !pedidoId || !usuario) return false;
    // Paradas EFETIVAS: a confirmação de milissegundos atrás ainda não voltou
    // no snapshot da tela (ver `remendos.ts`). Exceções também — o app as
    // confirma na porta.
    const efetivas = efetivasDaRota(rota);
    const parada = [...efetivas.paradas, ...efetivas.excecoes].find((p) => p.pedidoId === pedidoId);
    if (!parada) return false;
    // Parada já resolvida não gera segunda entrega (proteção contra toque
    // duplo) — mas conta como "feito": quem chamou pode fechar a tela.
    if (parada.status === 'entregue' || parada.status === 'insucesso') return true;
    // Rota fechada: recusa ANTES do GPS, dizendo o que fazer. Confirmar a
    // reabriria sozinha; reabrir é decisão dele.
    if (!rotaAceitaConfirmacao(rota)) {
      window.alert(AVISO_ROTA_FECHADA);
      return false;
    }
    const anterior = confirmandoRef.current.get(pedidoId);
    if (anterior) {
      // Toque duplo na MESMA confirmação: ignora (o comprovante diz "registrando").
      if (!anterior.cancelada) return false;
      // Voltou atrás no meio e escolheu outro resultado: a anterior termina
      // sem gravar, e esta espera por ela.
      await anterior.fim;
      if (confirmandoRef.current.has(pedidoId)) return false;
    }
    let terminar!: () => void;
    const confirmacao = { cancelada: false, fim: new Promise<void>((r) => (terminar = r)) };
    confirmandoRef.current.set(pedidoId, confirmacao);
    const entregaId = novoIdDeEntrega();
    // A foto vai para a fila do aparelho JÁ, em paralelo com o GPS da guarda —
    // a espera dela some dentro da do GPS. O registro só leva o caminho se ela
    // estiver guardada: ele é imutável e não aceitaria corrigir depois.
    const gravandoFoto = comprovante.foto ? guardarComprovante(entregaId, comprovante.foto) : null;
    // Recusa do OPFS é tratada adiante (prazo/descarte); isto só evita o
    // "unhandled rejection" enquanto a guarda de distância espera o GPS.
    gravandoFoto?.catch(() => undefined);
    let fotoNoRegistro = false;
    const tela = paradas.find((pt) => pt.pedidoId === pedidoId);
    const cliente = dossies[parada.clienteId]?.cliente ?? null;
    try {
      // Destino "a mapear" tem pin sabidamente grosseiro (aproximado no
      // município): cobrar distância dele seria alarme falso em toda entrega.
      // Exceção não tem ponto nenhum.
      const pinConfiavel = tela?.status !== 'trilha' && tela?.coordenada != null;
      // Esta entrega vai ensinar o local da cliente?
      const vaiMarcar =
        resultado === 'entregue' &&
        comprovante.marcarLocal === true &&
        !tela?.localConfirmado &&
        !tela?.entregaEmOutroLocal;
      // As leituras da PORTA, guardadas antes de o comprovante fechar.
      const leiturasDaPorta = leiturasDaPortaDe(pedidoId);
      // Posição do REGISTRO. Sem guarda (destino "a mapear", exceção) não há
      // espera de GPS — e não ganha uma, nem para marcar o local: o local é
      // aprendido DEPOIS do registro. Esperar aqui reabria a janela em que o
      // Android mata o app (WhatsApp do recibo) e a entrega não era registrada.
      let posicao = posicaoParaRegistro(leituraDaTela ?? posicaoLista, Date.now());
      let lida: LeituraDoLocal | null = null;
      if (pinConfiavel) {
        lida = await leituraAtual();
        // A MESMA leitura da guarda vai para o registro. Antes ele lia o GPS de
        // novo DEPOIS de gravar a rota (até 8 s), e o app morto nessa janela —
        // o Android mata o PWA ao abrir o WhatsApp do recibo — perdia o registro.
        posicao = posicaoDaLeitura(lida) ?? posicao;
        // Desistiu enquanto o GPS respondia: nem a pergunta da guarda aparece.
        if (confirmacao.cancelada) return false;
      }
      if (pinConfiavel) {
        // Pin confirmado em campo manda sobre a coordenada da publicação — a
        // MESMA precedência da navegação e do mapa. Medir contra o pin velho
        // acusaria distância errada justamente no cliente recém-corrigido.
        // Entrega no local do escritório (8.4): mede contra ESSE ponto.
        const referencia = tela!.entregaEmOutroLocal
          ? tela!.coordenada!
          : (cliente?.coordenada ?? tela!.coordenada!);
        const lidaBoa = posicaoDaLeitura(lida);
        const distancia = lidaBoa ? distanciaEmMetros(lidaBoa, referencia) : null;
        if (distancia != null && distancia > LIMIAR_GUARDA_M) {
          const acao =
            resultado === 'entregue' ? 'Confirmar a entrega' : 'Registrar o insucesso';
          // Longe do ponto de um local AINDA NÃO confirmado é, muitas vezes, o
          // endereço velho — e esta entrega é justamente o que o corrige. Mas é
          // também o cartão ERRADO (a outra Maria): a pergunta leva o nome, para
          // ele conferir em vez de só aceitar.
          const nome = tela?.cliente ?? parada.nome;
          const texto = vaiMarcar
            ? `Você está a ${formatarDistancia(distancia)} do endereço de ${nome} no romaneio.\n\n` +
              `Você está mesmo na porta de ${nome}? Se ela mora AQUI, o endereço dela está ` +
              `desatualizado — ao confirmar, este passa a ser o local dela no mapa.\n\n${acao}?`
            : `Você está a ${formatarDistancia(distancia)} do ponto deste cliente.\n\n` +
              `${acao} mesmo assim?`;
          if (!window.confirm(texto)) return false;
        }
      }
      // Estourado o prazo, a entrega segue SEM foto e o motorista é avisado:
      // travar a confirmação na porta por causa da foto é pior.
      const fotoGuardada = gravandoFoto ? await comPrazo(gravandoFoto, PRAZO_FOTO_MS) : false;
      if (confirmacao.cancelada) return false;
      // Relida DEPOIS das esperas: confirmações dentro dessa janela partiam do
      // mesmo array e a segunda desfazia a primeira. A tela pode ainda não ter
      // a confirmação de agora há pouco — `efetivasDaRota` tem.
      const rotaAgora = rotaAtualRef.current;
      if (!rotaAgora || rotaAgora.id !== rota.id) return false;
      const efetivasAgora = efetivasDaRota(rotaAgora);
      const paradaAgora = [...efetivasAgora.paradas, ...efetivasAgora.excecoes].find(
        (p) => p.pedidoId === pedidoId,
      );
      if (!paradaAgora) return false;
      if (paradaAgora.status === 'entregue' || paradaAgora.status === 'insucesso') return true;
      if (!rotaAceitaConfirmacao(rotaAgora)) {
        window.alert(AVISO_ROTA_FECHADA);
        return false;
      }
      // Lote rota+pedido e registro de entrega no MESMO tick, sem espera no meio.
      registrarResultado(rotaAgora, pedidoId, resultado, usuario.uid, {
        entregaId,
        posicao,
        recebidoPor: comprovante.recebidoPor,
        fotoGuardada,
      });
      fotoNoRegistro = fotoGuardada;
      // As outras notas da MESMA cliente, no mesmo tick e com o mesmo
      // resultado, posição e nome de quem recebeu — cada uma com o seu
      // registro de entrega (imutável, um por pedido). Partem das paradas
      // efetivas, que já têm esta confirmada (remendo), então nenhuma desfaz
      // a anterior. A foto fica só na primeira: é o mesmo pacote na mão dela.
      if (comprovante.juntas) {
        const efetivasDepois = efetivasDaRota(rotaAgora);
        for (const outra of outrasNotasDaCliente([...efetivasDepois.paradas, ...efetivasDepois.excecoes], pedidoId)) {
          registrarResultado(rotaAgora, outra.pedidoId, resultado, usuario.uid, {
            entregaId: novoIdDeEntrega(),
            posicao,
            recebidoPor: comprovante.recebidoPor,
            fotoGuardada: false,
          });
        }
      }
      if (fotoGuardada) void processarFilaComprovantes();
      else if (comprovante.foto) setFotoNaoGuardada(true);
      // Disse "Sim, estou na porta": a foto da fachada é pedida JÁ, com ele
      // ainda de frente para a casa. Esperar a decisão do local (GPS, até 8 s
      // mais) fazia o pedido aparecer depois, no alto da lista, quando ele já
      // tinha virado as costas (pedido do motorista, 23/12/2026).
      if (
        pedirFotoDaFachada({
          entregue: resultado === 'entregue',
          naPortaDela: comprovante.marcarLocal === true,
          entregaEmOutroLocal: tela?.entregaEmOutroLocal ?? false,
          jaTemFoto: Boolean(cliente?.fotoReferenciaPath),
        })
      ) {
        abrirPedidoDaFachada(parada.clienteId, tela?.cliente ?? parada.nome, usuario.uid);
      }
      // DEPOIS do registro, nunca antes: a entrega não espera nem depende do
      // local. Sem leitura feita para a guarda, o GPS é lido agora — já com a
      // entrega gravada na fila.
      void aprenderLocal({
        resultado,
        clienteId: parada.clienteId,
        nome: tela?.cliente ?? parada.nome,
        entregaEmOutroLocal: tela?.entregaEmOutroLocal ?? false,
        marcarLocal: comprovante.marcarLocal === true,
        cliente,
        jaTemFoto: Boolean(cliente?.fotoReferenciaPath),
        leituras: [...leiturasDaPorta, lida, leituraDaTela],
        lerAgora: vaiMarcar && lida === null,
      });
      // Só fecha o comprovante DESTA parada. Fechar qualquer um apagava o da
      // parada seguinte, aberto e preenchido (nome digitado, foto tirada)
      // enquanto esta esperava o GPS — duas clientes na mesma casa.
      setInsucessoAberto(fecharSeForDaParada(pedidoId));
      setComprovanteDe(fecharSeForDaParada(pedidoId));
      return true;
    } finally {
      confirmandoRef.current.delete(pedidoId);
      terminar();
      // Foto guardada sem registro que a aponte (guarda cancelada, prazo
      // estourado, parada já resolvida) sai da fila — senão subia órfã. Se a
      // gravação ainda não terminou, o descarte roda depois dela.
      if (gravandoFoto && !fotoNoRegistro) {
        void gravandoFoto.then(
          () => descartarComprovanteGuardado(entregaId),
          () => undefined,
        );
      }
    }
  }

  /**
   * A entrega vira o local da cliente? A regra é pura (`decidirLocalDaEntrega`);
   * aqui ficam a pergunta ao motorista, a gravação e o aviso na tela.
   */
  async function aprenderLocal(e: {
    resultado: ResultadoEntrega;
    clienteId: string;
    nome: string;
    entregaEmOutroLocal: boolean;
    marcarLocal: boolean;
    cliente: Parameters<typeof decidirLocalDaEntrega>[0]['cliente'];
    leituras: Array<LeituraDoLocal | null | undefined>;
    /** Nenhuma leitura feita na confirmação: ler o GPS agora (até 8 s). */
    lerAgora: boolean;
    jaTemFoto: boolean;
  }) {
    if (!usuario) return;
    const uid = usuario.uid;
    const candidatas = e.lerAgora ? [...e.leituras, await leituraAtual()] : e.leituras;
    const agoraMs = Date.now();
    const leitura = leituraParaOLocal(candidatas, agoraMs, parametrosTrilha.precisaoMaximaM);
    const decisao = decidirLocalDaEntrega({
      resultado: e.resultado,
      clienteId: e.clienteId,
      entregaEmOutroLocal: e.entregaEmOutroLocal,
      marcarLocal: e.marcarLocal,
      cliente: e.cliente,
      leitura,
      agoraMs,
      precisaoMaximaM: parametrosTrilha.precisaoMaximaM,
      ultimaMarcacao: maisRecente(lerUltimaMarcacao(), ultimaMarcacaoRef.current),
    });
    if (decisao.acao === 'marcar' || decisao.acao === 'perguntar') {
      // Mesmo ponto da cliente anterior, há pouco: mesma casa (mãe e filha),
      // vizinha de porta — ou as duas confirmadas do caminhão. Só ele sabe.
      // A pergunta espera um instante: `window.confirm` trava a página, e
      // aberto colado ao registro segurava a gravação da entrega no aparelho.
      if (decisao.acao === 'perguntar') await new Promise((r) => setTimeout(r, 300));
      if (
        decisao.acao === 'perguntar' &&
        !window.confirm(
          `O local de ${decisao.outraCliente} foi marcado neste mesmo ponto há pouco.\n\n` +
            `${e.nome} MORA AQUI — mesma casa ou vizinha de porta?\n\n` +
            // 22/12/2026: três clientes deixadas na casa de uma amiga caíram
            // no OK — "confirmei de longe" não descrevia o caso delas.
            'OK — sim, ela mora aqui: marcar\n' +
            'Cancelar — não: deixei com outra pessoa, ou longe da casa dela',
        )
      ) {
        // A foto da fachada, pedida no "Sim", seria da casa errada.
        setFachada((atual) =>
          atual?.clienteId === e.clienteId && atual.estado === 'pedir' ? null : atual,
        );
        apagarFachadaPendente(e.clienteId);
        return;
      }
      confirmarPin(e.clienteId, decisao.ponto, uid, decisao.pontoDoEndereco);
      ultimaMarcacaoRef.current = { clienteId: e.clienteId, nome: e.nome, ponto: decisao.ponto, emMs: agoraMs };
      gravarUltimaMarcacao(ultimaMarcacaoRef.current);
      setAvisoLocal({
        tipo: 'marcado',
        nome: e.nome,
        precisaoM: leitura?.precisaoM ?? null,
        distanciaDoEnderecoM: decisao.distanciaDoEnderecoM,
      });
      return;
    }
    if (decisao.acao === 'divergente') {
      setAvisoLocal({ tipo: 'divergente', nome: e.nome, distanciaM: decisao.distanciaM });
      return;
    }
    // Ele quis marcar e o GPS não deixou: tem de saber que o local ficou para depois.
    if (decisao.motivo === 'sem-gps' || decisao.motivo === 'gps-impreciso') {
      setAvisoLocal({ tipo: 'sem-gps', nome: e.nome });
      return;
    }
    // Quem disse "Sim" já teve a foto pedida na confirmação. Aqui sobra o
    // local já confirmado (sem a pergunta): está na porta se a leitura bate. Os 300 m
    // do "divergente" são folga para não acusar mudança de casa, largos demais
    // para dizer que a casa na frente da câmera é a dela.
    if (decisao.motivo === 'ja-confirmado') {
      const ponto = e.cliente?.coordenada;
      pedirFachada(Boolean(leitura && ponto && distanciaEmMetros(leitura, ponto) <= 60));
    }

    function pedirFachada(naPortaDela: boolean) {
      if (
        pedirFotoDaFachada({
          entregue: e.resultado === 'entregue',
          naPortaDela,
          entregaEmOutroLocal: e.entregaEmOutroLocal,
          jaTemFoto: e.jaTemFoto,
        })
      ) {
        // Não troca um pedido ainda aberto (o desta ou o da cliente anterior).
        if (fachadaRef.current?.uid !== uid) abrirPedidoDaFachada(e.clienteId, e.nome, uid);
      }
    }
  }

  /** Na tela E no aparelho: a câmera, no toque seguinte, pode matar a página. */
  function abrirPedidoDaFachada(clienteId: string, nome: string, uid: string) {
    gravarFachadaPendente({ uid, clienteId, nome, fase: 'pedir' });
    setFachada({ uid, clienteId, nome, estado: 'pedir' });
  }

  async function guardarFachada(arquivo: Blob) {
    const alvo = fachada;
    if (!alvo) return;
    const { uid, clienteId, nome } = alvo;
    // Se morrer daqui para a frente, foi preparando a foto, e não na câmera.
    gravarFachadaPendente({ uid, clienteId, nome, fase: 'guardando' });
    setFachada({ uid, clienteId, nome, estado: 'guardando' });
    // Só mexe na folha se ela ainda é DESTA cliente: uma entrega confirmada
    // enquanto a foto era preparada já abriu o pedido da próxima.
    const concluir = (estado: 'guardada' | 'erro', aviso: string | null = null) =>
      setFachada((atual) =>
        atual?.clienteId === clienteId ? { uid, clienteId, nome, estado, aviso } : atual,
      );
    try {
      // A MESMA fila do dossiê (OPFS, sobe quando houver rede): a foto é a
      // referência da cliente, não do pedido.
      await enfileirarFoto(clienteId, await redimensionarFoto(arquivo));
      apagarFachadaPendente(clienteId);
      navigator.vibrate?.(80);
      concluir('guardada');
    } catch (erro) {
      console.error('Falha ao guardar a foto da fachada', erro);
      // O erro já está na tela: se o app fechar depois, a volta só refaz o pedido,
      // sem dizer que a foto se perdeu porque o app fechou.
      if (lerFachadaPendente()?.clienteId === clienteId) {
        gravarFachadaPendente({ uid, clienteId, nome, fase: 'pedir' });
      }
      concluir('erro', textoDoErroAoGuardar(erro));
    }
  }

  // O componente Mapa recria o MapLibre quando as props mudam de identidade;
  // os snapshots de dossiê renovam `paradas` a cada chegada, então os pontos
  // só devem trocar de identidade quando algo visível no mapa mudar de fato.
  // O pedidoId ENTRA na chave. Sem ele, duas rotas com o mesmo cliente, mesma
  // posição e mesmo status davam a MESMA chave — e o memo devolvia os pontos da
  // rota anterior, com os pedidoIds antigos. Tocar no marcador chamaria um
  // pedidoId que não existe na rota aberta, e a navegação não abria. Produção
  // tem exatamente esse caso: duas rotas do mesmo dia com a mesma parada.
  // Exceções não têm ponto: ficam fora do mapa (e vêm DEPOIS das paradas no
  // array, então o índice de foco das paradas não muda).
  const comPonto = paradas.filter((p): p is ParadaTela & { coordenada: GeoPonto } => p.coordenada != null);
  const chavePontos = comPonto
    .map((p) => `${p.pedidoId}:${p.ordem}:${p.status}:${p.coordenada.lat},${p.coordenada.lng}`)
    .join('|');
  const pontosMapa = useMemo(
    () =>
      comPonto.map((p) => ({
        ordem: p.ordem,
        cliente: p.cliente,
        coordenada: p.coordenada,
        status: p.status,
        pedidoId: p.pedidoId,
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chavePontos],
  );

  const entregues = paradas.filter((p) => p.status === 'entregue').length;

  const contagem = useMemo((): Record<Filtro, number> => {
    const conta = (fs: ParadaTela['status'][]) => paradas.filter((p) => fs.includes(p.status)).length;
    return {
      todas: paradas.length,
      a_entregar: conta(STATUS_DO_FILTRO.a_entregar),
      entregues: conta(STATUS_DO_FILTRO.entregues),
      insucessos: conta(STATUS_DO_FILTRO.insucessos),
      rural: conta(STATUS_DO_FILTRO.rural),
      urbana: conta(STATUS_DO_FILTRO.urbana),
    };
  }, [paradas]);

  const paradasFiltradas = useMemo(
    () =>
      filtro === 'todas'
        ? paradas
        : paradas.filter((p) => STATUS_DO_FILTRO[filtro].includes(p.status)),
    [paradas, filtro],
  );

  /**
   * O GPS da LISTA liga em dois casos: quando o motorista pede "mais perto de
   * mim", e quando a rota esta em execucao e o Admin Estoque acompanha a posicao.
   * Nunca durante a navegacao — ela tem o watch dela, e dois `watchPosition` no
   * mesmo aparelho e o dobro de acordar o GPS pelo mesmo dado.
   */
  const rotaEmExecucao = rota?.status === 'em_execucao';
  const { leitura: posicaoLista } = usePosicao(
    // Com o comprovante aberto ele está NA PORTA: é a leitura que marca o local.
    (porProximidade || rotaEmExecucao || comprovanteDe != null) && !navegandoPara,
  );
  /**
   * As leituras desde que o comprovante abriu — candidatas a posição da PORTA
   * (quem escolhe é `leituraParaOLocal`: a mais recente que cabe no teto).
   * Leitura de antes da abertura não entra: com o caminhão andando, uma leitura
   * boa de 20 s atrás é de outra rua. Guarda só as últimas.
   */
  const portaRef = useRef<{ pedidoId: string; desdeMs: number; leituras: LeituraDoLocal[] } | null>(null);
  useEffect(() => {
    if (!comprovanteDe) {
      portaRef.current = null;
      return;
    }
    if (portaRef.current?.pedidoId !== comprovanteDe.pedidoId) {
      portaRef.current = { pedidoId: comprovanteDe.pedidoId, desdeMs: Date.now(), leituras: [] };
    }
    if (posicaoLista && posicaoLista.t >= portaRef.current.desdeMs - 2000) {
      portaRef.current.leituras = [...portaRef.current.leituras.slice(-9), posicaoLista];
    }
  }, [comprovanteDe, posicaoLista]);
  function leiturasDaPortaDe(pedidoId: string): LeituraDoLocal[] {
    return portaRef.current?.pedidoId === pedidoId ? portaRef.current.leituras : [];
  }
  // Compartilhamento com o Admin Estoque enquanto ele NAO esta navegando; dentro
  // da navegacao quem compartilha e a propria tela, com a leitura que ela ja
  // tem. Para sozinho quando a rota conclui.
  const { compartilhando } = useCompartilharPosicao(
    rota ? { id: rota.id, status: rota.status } : null,
    navegandoPara ? null : posicaoLista,
    usuario?.uid ?? null,
  );
  const posicao = useMemo(
    () => (posicaoLista ? { lat: posicaoLista.lat, lng: posicaoLista.lng } : null),
    [posicaoLista],
  );
  const paradasNaTela = useMemo((): Array<ParadaTela & { distanciaM: number | null }> => {
    // Rota própria: a ordem é a dele, e a lista é para ACHAR a cliente na porta.
    if (modo === 'propria') {
      return buscarParadas(paradasFiltradas, busca).map((p) => ({ ...p, distanciaM: null }));
    }
    if (!porProximidade) return paradasFiltradas.map((p) => ({ ...p, distanciaM: null }));
    // Exceção não tem ponto para medir: vai para o fim, na ordem do papel.
    const medidas = paradasFiltradas.filter(
      (p): p is ParadaTela & { coordenada: GeoPonto } => p.coordenada != null,
    );
    const semPonto = paradasFiltradas
      .filter((p) => p.coordenada == null)
      .map((p) => ({ ...p, distanciaM: null }));
    const ordenadas = ordemEstrada
      ? aplicarOrdemSugerida(medidas, ordemEstrada, posicao)
      : ordenarPorProximidade(medidas, posicao);
    return [...ordenadas, ...semPonto];
  }, [modo, busca, paradasFiltradas, porProximidade, ordemEstrada, posicao]);
  /**
   * O GPS distingue mesmo a 1ª da 2ª? `watchPosition` entrega primeiro uma
   * posição de rede (±km em zona rural) e só depois refina — nesse intervalo a
   * ordem sai embaralhada com cara de certa. Só vale para a linha reta: a
   * ordem por estrada vem do OSRM, que já parte da posição enviada.
   */
  const incerta = useMemo(
    () =>
      !ordemEstrada &&
      ordemIncerta(
        paradasNaTela.filter(
          (p): p is ParadaTela & { coordenada: GeoPonto; distanciaM: number | null } => p.coordenada != null,
        ),
        posicaoLista?.precisaoM ?? null,
      ),
    [paradasNaTela, ordemEstrada, posicaoLista],
  );

  // A primeira ainda por entregar é "a próxima" — só faz sentido com a lista
  // realmente ordenada por distância (ou pela sugestão da estrada).
  const proximaPedidoId =
    porProximidade && posicao
      ? (paradasNaTela.find((p) => p.status === 'pendente' || p.status === 'trilha')?.pedidoId ??
        null)
      : null;

  /** Aviso da parada com a janela relativa a AGORA (chamada no toque). */
  function mensagemDaParada(p: ParadaTela): string {
    return mensagemDeRota(new Date(), p.etaMin ?? 0, p.ordem - 1, parametrosAviso);
  }

  /**
   * Recibo com a hora da ENTREGA, não a do toque.
   *
   * O aviso de chegada é uma previsão e por isso é refeito no toque; o recibo é
   * o oposto — afirma um fato passado. Montá-lo com `new Date()` fazia o cliente
   * receber "entrega registrada às 14h20" quando a entrega foi às 14h05, e a
   * diferença cresce com a demora em mandar. Recibo com hora errada é pior que
   * recibo nenhum.
   *
   * `new Date()` só como último recurso, para rota antiga sem o campo.
   */
  function mensagemDoRecibo(p: ParadaTela): string {
    const quando = p.confirmadaEm ? new Date(p.confirmadaEm) : new Date();
    // Rota publicada antes da denormalização não traz numeroNota — mas o
    // pedidoId É a chave de acesso, e o número da nota mora dentro dela.
    const daChave = p.numeroNota == null && p.pedidoId ? notaDaChaveDeAcesso(p.pedidoId) : null;
    return mensagemDeRecibo(quando, p.recebidoPor ?? null, parametrosAviso, {
      numeroPedido: p.numeroPedido,
      numeroNota: p.numeroNota ?? daChave?.numeroNota,
      itens: p.itensNota,
      // Pedido da planilha nao tem lista, so o total — sem isto o recibo
      // omitia a mercadoria inteira.
      quantidadeMateriais: p.itens,
    });
  }

  async function refinarPorEstrada() {
    if (!rota || !posicao) return;
    setRefinando(true);
    setErroOrdem(null);
    try {
      setOrdemEstrada(await ordemSugerida(rota.id, posicao));
    } catch (e) {
      setErroOrdem(e instanceof Error ? e.message : 'Não deu para calcular agora');
    } finally {
      setRefinando(false);
    }
  }

  if (carregando) {
    return <div className="tela-login"><div className="sub-login">CARREGANDO…</div></div>;
  }

  if (!usuario) {
    return <Login entrar={entrar} />;
  }

  const paradaNavegando =
    rota && navegandoPara ? (rota.paradas.find((p) => p.pedidoId === navegandoPara) ?? null) : null;

  if (rota && paradaNavegando) {
    // Demais paradas por entregar, na ordem publicada — o número no mapa é o
    // mesmo do cartão, senão o motorista teria duas numerações para conciliar.
    const outrasParadas = rota.paradas
      .map((p, i) => ({ parada: p, ordem: p.numero ?? i + 1 }))
      .filter(
        ({ parada: p }) =>
          p.pedidoId !== paradaNavegando.pedidoId &&
          p.status !== 'entregue' &&
          p.status !== 'insucesso',
      )
      .map(({ parada: p, ordem }) => ({
        pedidoId: p.pedidoId,
        ordem,
        nome: p.nome,
        // Pin confirmado em campo na frente da coordenada da publicação —
        // mesma precedência do destino atual, para o marcador não cair num
        // ponto que já se sabe errado.
        coordenada: pontoDaParada(p, dossies[p.clienteId]?.cliente),
      }));
    return (
      <Navegacao
        // Trocar de parada REMONTA a tela: chegada, pin ajustado, gravação e
        // traçado recalculado são estado DAQUELA parada e têm de zerar juntos.
        key={paradaNavegando.pedidoId}
        rota={rota}
        parada={paradaNavegando}
        dossie={dossies[paradaNavegando.clienteId] ?? null}
        uid={usuario.uid}
        estilo={estilo}
        estiloKey={mapaOffline.urlFonte ?? 'online'}
        parametros={parametrosTrilha}
        parametrosAviso={parametrosAviso}
        outrasParadas={outrasParadas}
        aoTrocarParada={setNavegandoPara}
        aoCancelarConfirmacao={cancelarConfirmacao}
        aoResolver={(pedidoId, resultado, comprovante, leituraDaTela) =>
          resolver(pedidoId, resultado, comprovante ?? {}, leituraDaTela ?? null)
        }
        // Só fecha se ainda é ESTA parada: trocar de parada no mapa com o
        // "Registrando… (lendo o GPS)" da anterior em curso fazia o registro
        // dela, ao terminar, fechar a navegação nova — e descartar a trilha.
        aoFechar={() => {
          const desta = paradaNavegando.pedidoId;
          setNavegandoPara((atual) => (atual === desta ? null : atual));
        }}
      />
    );
  }

  // Guarda de egresso (seção 12): download só em Wi-Fi; rede indetectável
  // pede confirmação em vez de bloquear.
  function baixarMapaComGuarda() {
    const mb = Math.round((mapaOffline.atualizacao?.tamanhoBytes ?? 0) / 1e6);
    const rede = tipoDeRede();
    if (rede === 'celular') {
      window.alert(`Download de ~${mb} MB — conecte ao Wi-Fi da base para baixar.`);
      return;
    }
    if (rede === 'desconhecida' && !window.confirm(`Não deu para confirmar o Wi-Fi. Baixar ~${mb} MB agora?`)) {
      return;
    }
    mapaOffline.baixar();
  }

  return (
    <div className="app">
      {/* Versão nova disponível. NÃO recarrega sozinho: no meio de um
          comprovante — nome digitado, foto anexada — a recarga perderia o que
          ele acabou de fazer na porta do cliente. Ele escolhe a hora. */}
      {atualizacao.temAtualizacao && (
        <button className="faixa-atualizacao" onClick={() => atualizacao.aplicar?.()}>
          ⬆ Nova versão disponível — toque para atualizar
        </button>
      )}
      <header className="topo">
        <div className="topo-marca">
          <img src="/logo.png" className="logo-marca" alt="Alcina Maria" />
          <div>
            <h1>Rota do dia</h1>
            <div className="dia">
              {rota ? `${rota.data} · ${rota.origemNome.toUpperCase()}` : 'SEM ROTA PUBLICADA'}
            </div>
          </div>
        </div>
        {/* O motorista VE que esta compartilhando. Nao e detalhe de
            interface: monitorar quem trabalha sem que a pessoa saiba nao se
            faz, e um indicador discreto e permanente resolve isso sem virar
            alarme. */}
        {compartilhando && (
          <span className="compartilhando" title="A posição está sendo compartilhada com o Admin Estoque enquanto a rota está em execução">
            📡 Admin Estoque acompanha
          </span>
        )}
        <div className="topo-acoes">
          <button
            className="tema-botao"
            onClick={() => setTema(tema === 'galpao' ? 'patio' : 'galpao')}
            aria-label="Alternar tema claro/escuro"
          >
            {tema === 'galpao' ? '☀ PÁTIO' : '● GALPÃO'}
          </button>
          <button className="tema-botao" onClick={() => void sair()} aria-label="Sair da conta">
            SAIR
          </button>
        </div>
      </header>

      {/* Discreta e permanente: não bloqueia nada (com rede tudo sobe na hora),
          mas sem sinal ele precisa saber que fechar o app perde o que confirmou. */}
      {cacheEmMemoria && (
        <div className="faixa-cache-memoria" role="status">
          ⚠ Este aparelho não está guardando os registros sem sinal. Com rede, tudo sobe na
          hora; sem rede, não feche o app até o sinal voltar.
        </div>
      )}

      {rota && (
        <div className="faixa-rota">ROTA PUBLICADA · {rota.distanciaTotalKm} km · {Math.floor(rota.duracaoTotalMin / 60)}h{String(rota.duracaoTotalMin % 60).padStart(2, '0')}</div>
      )}

      {/* Fora do bloco da rota: a vistoria da saída pode vir antes de o Admin
          Estoque publicar. */}
      <ChecklistVeicular texto="Checklist do veículo" />

      {mapaOffline.pronto && (mapaOffline.baixando != null || mapaOffline.atualizacao) && (
        <section className="mapa-offline">
          <div className="mapa-offline-info">
            <div className="mapa-offline-titulo">Mapa offline</div>
            {mapaOffline.baixando != null ? (
              <>
                <div className="mapa-offline-texto">
                  Baixando… {Math.round(mapaOffline.baixando * 100)}%
                </div>
                <div className="progresso">
                  <div
                    className="progresso-preenchido"
                    style={{ width: `${Math.round(mapaOffline.baixando * 100)}%` }}
                  />
                </div>
              </>
            ) : (
              <div className="mapa-offline-texto">
                {mapaOffline.erro
                  ? `Falha no download — ${mapaOffline.erro}`
                  : `${
                      mapaOffline.versaoInstalada
                        ? `Nova versão de ${versaoLegivel(mapaOffline.atualizacao!.versao)}`
                        : 'Mapa de Alagoas para navegar sem sinal'
                    } · ${Math.round(mapaOffline.atualizacao!.tamanhoBytes / 1e6)} MB — baixe no Wi-Fi da base`}
              </div>
            )}
          </div>
          {mapaOffline.baixando == null && (
            <button className="mapa-offline-botao" onClick={baixarMapaComGuarda}>
              {mapaOffline.erro ? '↻ Tentar de novo' : mapaOffline.versaoInstalada ? '⬇ Atualizar' : '⬇ Baixar'}
            </button>
          )}
        </section>
      )}

      {/* Sem rota não há o que desenhar: o mapa da visão geral existe para
          mostrar as paradas do dia. Na rota própria ele sai: a ordem é do
          motorista, e o mapa mostraria pontos de endereço que ninguém conferiu. */}
      {rota &&
        modo === 'automatizada' &&
        (mapaOffline.pronto && cd ? (
          <LimiteDeErro oQue="O mapa do dia">
            <Mapa
              cd={cd}
              paradas={pontosMapa}
              polyline={rota.polylinePlanejada}
              estilo={estilo}
              // Rota fechada é histórico: navegar até a parada levava a
              // confirmá-la, e confirmar reabria a rota sozinha.
              aoEscolherParada={rotaAceitaConfirmacao(rota) ? setNavegandoPara : undefined}
              paradaFocada={paradaFocada}
              aoFocarParada={setParadaFocada}
            />
          </LimiteDeErro>
        ) : (
          <div className="mapa" />
        ))}
      {rota && modo === 'automatizada' && paradaFocada != null && paradas[paradaFocada] && (
        <div className="foco-trecho">
          Mostrando o caminho até a <strong>{paradas[paradaFocada]!.rotulo}</strong>{' '}
          · {paradas[paradaFocada]!.cliente}
          <button onClick={() => setParadaFocada(null)}>ver rota toda</button>
        </div>
      )}
      {/* Estado do mapa embarcado: interessa mesmo sem rota, porque baixá-lo é
          o que o motorista faz no Wi-Fi da base ANTES de sair. */}
      <div className="mapa-nota">
        {mapaOffline.versaoInstalada
          ? `Mapa embarcado de ${versaoLegivel(mapaOffline.versaoInstalada)} — navega sem sinal`
          : 'Basemap online — baixe o mapa offline para navegar sem sinal'}
      </div>

      {rotas.length === 0 && (
        <section className="sem-rota">
          <div className="sem-rota-titulo">Nenhuma rota publicada para você</div>
          <p>
            Quando o Admin Estoque publicar a rota do dia, ela aparece aqui sozinha — e fica no
            aparelho, para você seguir mesmo sem sinal.
          </p>
          <p className="sem-rota-dica">
            Aproveite o Wi-Fi da base para baixar o mapa offline, se ainda não baixou.
          </p>
        </section>
      )}

      {/* As abas ficam FORA do bloco da rota: com a aba vazia (só fechadas, ou
          só abertas) não pode sumir a navegação, senão ele fica preso numa
          lista vazia sem como voltar. */}
      {rotas.length > 0 && (
        <>
          <nav className="abas-rota" role="tablist" aria-label="Rotas">
            {(['abertas', 'fechadas'] as const).map((id) => (
              <button
                key={id}
                role="tab"
                aria-selected={abaRota === id}
                className="aba-rota"
                onClick={() => {
                  setAbaRota(id);
                  // Escolha à mão zerada: a rota da aba anterior não é desta.
                  setRotaEscolhidaId(null);
                  setParadaFocada(null);
                }}
              >
                {id === 'abertas' ? 'Rotas abertas' : 'Fechadas'}{' '}
                <span className="aba-contagem">{listas[id].length}</span>
              </button>
            ))}
          </nav>

          {/* O seletor só aparece quando há escolha a fazer — numa rota só, ele
              seria ruído entre o motorista e o trabalho. */}
          {listas[abaRota].length > 1 && (
            <div className="seletor-rota">
              {listas[abaRota].map((r) => {
                const feitas = r.paradas.filter(
                  (p) => p.status === 'entregue' || p.status === 'insucesso',
                ).length;
                return (
                  <button
                    key={r.id}
                    className={`chip-rota${rota?.id === r.id ? ' ativa' : ''}`}
                    aria-pressed={rota?.id === r.id}
                    onClick={() => {
                      setRotaEscolhidaId(r.id);
                      setParadaFocada(null);
                    }}
                  >
                    {r.data.slice(8, 10)}/{r.data.slice(5, 7)} · {feitas}/{r.paradas.length}
                  </button>
                );
              })}
            </div>
          )}

          {listas[abaRota].length === 0 && (
            <div className="vazio-rota">
              {abaRota === 'abertas'
                ? 'Nenhuma rota aberta agora — o que você fechou está na aba Fechadas.'
                : 'Nenhuma rota fechada nos últimos 7 dias.'}
            </div>
          )}
        </>
      )}

      {/* Escritas recusadas: uma frase por tipo, e a faixa fica até a
          conferência aplicar ou ele dispensar — sumir sozinha escondia o
          registro que não ficou guardado. */}
      {falhasSync.length > 0 && (
        <div className="aviso-outra-rota aviso-dispensavel" role="alert">
          {falhasSync.map((f) => (
            <p key={`${f.rotaId}:${f.tipo}`}>⚠ {textoDaFalha(f.tipo)}</p>
          ))}
          <button type="button" onClick={() => setFalhasSync([])}>
            Entendi
          </button>
        </div>
      )}
      {/* Foto parada no aparelho: sem isto ninguém sabia que ela existia. */}
      {(textoDaFila(filaDeFotos) || filaDeFotos.erroFachada || filaDeFotos.erroComprovante) && (
        <div className="aviso-outra-rota aviso-dispensavel" role="status">
          {textoDaFila(filaDeFotos) && (
            <p>
              📷 {textoDaFila(filaDeFotos)}
              {filaDeFotos.enviando ? ' — enviando…' : ''}. Não limpe os dados do app até subir.
            </p>
          )}
          {filaDeFotos.erroFachada && <p>⚠ Fachada: {filaDeFotos.erroFachada}</p>}
          {filaDeFotos.erroComprovante && <p>⚠ Comprovante: {filaDeFotos.erroComprovante}</p>}
          {textoDaFila(filaDeFotos) && (
            <button
              type="button"
              disabled={filaDeFotos.enviando}
              onClick={() => {
                void processarFilaFotos();
                void processarFilaComprovantes();
              }}
            >
              Enviar agora
            </button>
          )}
        </div>
      )}
      {fotoNaoGuardada && (
        <div className="aviso-outra-rota aviso-dispensavel" role="alert">
          <p>
            ⚠ A foto do comprovante não foi guardada neste aparelho (memória cheia ou sem
            permissão). A entrega foi registrada SEM foto.
          </p>
          <button type="button" onClick={() => setFotoNaoGuardada(false)}>
            Entendi
          </button>
        </div>
      )}
      {rota && (
      <>
      {rotaFechada && (
        <div className="aviso-outra-rota">
          ✔ Rota fechada{rota?.concluidaEm ? ` às ${horaCurta(rota.concluidaEm)}` : ''}. Você está
          vendo o histórico — não dá para confirmar entrega aqui.
          {paradasPorResolver(rota!) > 0 && (
            <>
              {' '}
              Ficaram <strong>{paradasPorResolver(rota!)}</strong> parada(s) sem resolver.
            </>
          )}
        </div>
      )}

      {/* As duas formas de rodar: a dele (ordem própria, busca na porta) e a do
          app (ordem otimizada, navegação). A troca é dele, a qualquer hora. */}
      <div className="modo-rota" role="group" aria-label="Modo da rota">
        <button aria-pressed={modo === 'propria'} onClick={() => escolherModo('propria')}>
          🙋 Rota própria
        </button>
        <button aria-pressed={modo === 'automatizada'} onClick={() => escolherModo('automatizada')}>
          🧭 Rota automatizada
        </button>
      </div>
      <div className="modo-nota">
        {modo === 'propria'
          ? 'Você escolhe a ordem. Na porta, busque a cliente e confirme a entrega — o app marca o local dela.'
          : 'O app ordena e navega. Local "a confirmar" ainda pode ser o endereço velho do romaneio.'}{' '}
        <strong>
          {confirmadosNaRota} de {paradas.length}
        </strong>{' '}
        locais confirmados.
      </div>

      {avisoLocal && (
        <div
          className={`aviso-local${
            avisoLocal.tipo === 'marcado' &&
            !(avisoLocal.distanciaDoEnderecoM != null &&
              avisoLocal.distanciaDoEnderecoM > LIMIAR_ENDERECO_DESATUALIZADO_M)
              ? ''
              : ' alerta'
          }`}
          role="status"
        >
          {avisoLocal.tipo === 'marcado' && (
            <>
              <p>
                📍 Local de <strong>{avisoLocal.nome}</strong> marcado aqui
                {avisoLocal.precisaoM != null && ` (GPS ±${Math.round(avisoLocal.precisaoM)} m)`}. Vale
                para as próximas rotas, de qualquer motorista.
              </p>
              {avisoLocal.distanciaDoEnderecoM != null &&
                avisoLocal.distanciaDoEnderecoM > LIMIAR_ENDERECO_DESATUALIZADO_M && (
                  <p>
                    ⚠ O endereço do romaneio fica a{' '}
                    <strong>{formatarDistancia(avisoLocal.distanciaDoEnderecoM)}</strong> daqui — o
                    endereço dela está desatualizado. O escritório vai ver para corrigir.
                  </p>
                )}
            </>
          )}
          {avisoLocal.tipo === 'divergente' && (
            <p>
              ⚠ Entrega a <strong>{formatarDistancia(avisoLocal.distanciaM)}</strong> do local
              confirmado de <strong>{avisoLocal.nome}</strong>. Se ela mudou de casa, avise o
              escritório — o local dela NÃO foi trocado.
            </p>
          )}
          {avisoLocal.tipo === 'sem-gps' && (
            <p>
              GPS fraco agora — o local de <strong>{avisoLocal.nome}</strong> não foi marcado. A
              entrega ficou registrada; o local fica para a próxima entrega.
            </p>
          )}
          <div className="aviso-local-acoes">
            {/* O endereço velho tirava esta parada do lugar na ordem: com o
                local certo, a ordem do que falta pode mudar. Oferece, não faz. */}
            {modo === 'automatizada' &&
              avisoLocal.tipo === 'marcado' &&
              avisoLocal.distanciaDoEnderecoM != null &&
              avisoLocal.distanciaDoEnderecoM > LIMIAR_ENDERECO_DESATUALIZADO_M && (
                <button
                  onClick={() => {
                    setAvisoLocal(null);
                    setPorProximidade(true);
                    setOrdemEstrada(null);
                    setErroOrdem(null);
                    if (navigator.onLine && posicao) void refinarPorEstrada();
                  }}
                >
                  🛣 Reordenar o que falta a partir daqui
                </button>
              )}
            <button onClick={() => setAvisoLocal(null)}>OK</button>
          </div>
        </div>
      )}

      {fachada && fachada.uid === usuario.uid && (
        // Folha FIXA embaixo da tela: no alto da lista ela ficava fora da vista
        // de quem confirmou rolando até a parada.
        <div className="folha-fachada" role="dialog" aria-label="Foto da fachada">
          {fachada.estado === 'guardada' ? (
            <p>
              ✔ Foto da casa de <strong>{fachada.nome}</strong>{' '}
              {filaDeFotos.fachadas.includes(fachada.clienteId)
                ? 'guardada no celular, esperando envio.'
                : 'enviada.'}
            </p>
          ) : (
            <p>
              📷 <strong>Foto da fachada de {fachada.nome}</strong> — fica no dossiê dela: o próximo
              motorista reconhece a casa ao chegar.
            </p>
          )}
          {fachada.aviso && <p role="alert">⚠ {fachada.aviso}</p>}
          <div className="aviso-local-acoes">
            {fachada.estado !== 'guardada' && (
              <BotoesDeFoto
                rotuloCamera="Fotografar a fachada"
                ocupado={fachada.estado === 'guardando'}
                aoAbrirCamera={() =>
                  gravarFachadaPendente({
                    uid: fachada.uid,
                    clienteId: fachada.clienteId,
                    nome: fachada.nome,
                    fase: 'camera',
                  })
                }
                aoDesistirDaCamera={() =>
                  gravarFachadaPendente({
                    uid: fachada.uid,
                    clienteId: fachada.clienteId,
                    nome: fachada.nome,
                    fase: 'pedir',
                  })
                }
                aoEscolher={(arquivo) => void guardarFachada(arquivo)}
              />
            )}
            <button
              onClick={() => {
                apagarFachadaPendente(fachada.clienteId);
                setFachada(null);
              }}
            >
              {fachada.estado === 'guardada' ? 'OK' : 'Agora não'}
            </button>
          </div>
        </div>
      )}

      <div className="resumo">
        <div className="bloco">
          <div className="num">{paradas.length}</div>
          <div className="rot">Paradas</div>
        </div>
        <div className="bloco">
          <div className="num">{entregues}</div>
          <div className="rot">Entregues</div>
        </div>
        <div className="bloco">
          <div className="num">{paradas.length - entregues}</div>
          <div className="rot">Restantes</div>
        </div>
      </div>

      <nav className="abas-filtro" role="tablist" aria-label="Filtrar paradas">
        {/* Abas vazias somem, MENOS a que está selecionada: entregar a última
            parada rural fazia a aba Rural desaparecer com o filtro ainda nela,
            deixando a lista vazia sem nenhuma aba marcada. */}
        {ABAS_FILTRO.filter(
          (a) => a.id === 'todas' || a.id === 'a_entregar' || a.id === filtro || contagem[a.id] > 0,
        ).map((a) => (
          <button
            key={a.id}
            role="tab"
            aria-selected={filtro === a.id}
            className={`aba-filtro${a.id === 'rural' ? ' rural' : ''}`}
            onClick={() => setFiltro(a.id)}
          >
            {a.rotulo} <span className="aba-contagem">{contagem[a.id]}</span>
          </button>
        ))}
      </nav>

      {modo === 'propria' && (
        <input
          className="busca-parada"
          type="search"
          inputMode="search"
          enterKeyHint="search"
          placeholder="Buscar nome, nº do pedido, nº da parada ou rua"
          aria-label="Buscar parada"
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
        />
      )}

      {modo === 'automatizada' && (
      <div className="ordenacao">
        <button
          className="aba-filtro"
          aria-pressed={porProximidade}
          aria-selected={porProximidade}
          onClick={() => {
            setPorProximidade(!porProximidade);
            // A ordem por estrada foi calculada de onde o motorista ESTAVA:
            // sair e voltar ao modo recomeça pela linha reta, que é sempre atual.
            setOrdemEstrada(null);
            setErroOrdem(null);
          }}
        >
          📍 Mais perto de mim
        </button>
        {porProximidade && !posicao && <span className="ordenacao-aviso">procurando GPS…</span>}
        {porProximidade && posicao && rota && (
          <button className="aba-filtro" disabled={refinando} onClick={() => void refinarPorEstrada()}>
            {refinando ? '🛣 calculando…' : ordemEstrada ? '🛣 por estrada ✔' : '🛣 refinar por estrada'}
          </button>
        )}
      </div>
      )}
      {modo === 'automatizada' && porProximidade && (
        <div className="ordenacao-nota">
          {erroOrdem
            ? `⚠ ${erroOrdem} — seguindo pela distância em linha reta.`
            : ordemEstrada
              ? 'Ordem por distância de estrada, a partir de onde você está.'
              : incerta
                ? `⚠ GPS com ±${Math.round(posicaoLista?.precisaoM ?? 0)} m — as primeiras estão perto demais uma da outra para o aparelho separar. Espere o sinal firmar ou use "refinar por estrada".`
                : 'Ordem por distância em linha reta (funciona sem sinal). A ordem oficial da rota não muda.'}
          {/* A dúvida que aparece na primeira vez que alguém usa: "a mais perto
              de mim é a PARADA 04, por que ela não é a 01?". Porque as duas
              ordens respondem perguntas diferentes — e a oficial nem parte de
              onde o motorista está. */}
          <div className="ordenacao-explica">
            Os números (PARADA 01, 02…) são a ordem do Admin Estoque, calculada
            saindo do CD e voltando pra ele — por isso a mais perto de você pode
            ter número alto.
          </div>
        </div>
      )}

      {paradasNaTela.length === 0 && (
        <div className="vazio-filtro">
          {modo === 'propria' && busca.trim()
            ? `Ninguém com "${busca.trim()}" neste filtro.`
            : 'Nenhuma parada neste filtro.'}
        </div>
      )}

      {paradasNaTela.map((p) => (
        <article
          key={p.pedidoId ?? p.ordem}
          className={`parada${p.status === 'trilha' ? ' rural' : ''}${p.excecao ? ' excecao' : ''}`}
        >
          <div className="ordem">
            {p.excecao ? `EXCEÇÃO ${p.rotulo} · sem ponto no mapa` : p.rotulo}
            {/* Botão de verdade, com rótulo: antes o clique estava no texto
                "PARADA 05", sem nada indicando que era tocável — a função
                existia e ninguém achava. Só na automatizada, e só com ponto. */}
            {modo === 'automatizada' && !p.excecao && (() => {
              // O ÍNDICE no array, não o número impresso: depois que um pedido
              // sai do meio da rota, "PARADA 04" é o índice 2 — usar `ordem - 1`
              // focava a parada seguinte.
              const indice = paradas.findIndex((x) => x.pedidoId === p.pedidoId);
              const ativo = indice >= 0 && paradaFocada === indice;
              return (
                <button
                  className={`ver-caminho${ativo ? ' ativo' : ''}`}
                  onClick={() => setParadaFocada(ativo || indice < 0 ? null : indice)}
                >
                  {ativo ? '🔍 caminho em foco' : '🔍 ver caminho'}
                </button>
              );
            })()}
            {p.distanciaM != null && (
              <span className="parada-distancia">· {formatarDistancia(p.distanciaM)}</span>
            )}
            {p.pedidoId != null && p.pedidoId === proximaPedidoId && (
              <span className="chip-proxima">PRÓXIMA</span>
            )}
          </div>
          <h2>{p.cliente}</h2>
          <div className="endereco">{p.endereco}</div>
          {/* Endereço do romaneio × local confirmado: o motorista precisa saber
              em qual dos dois está confiando. */}
          {!p.entregaEmOutroLocal &&
            (p.localConfirmado ? (
              <span className="selo-local confirmado">📍 local confirmado em campo</span>
            ) : (
              <span className="selo-local">≈ local a confirmar na porta</span>
            ))}
          <div className="carga">
            {p.itens != null && `${p.itens} itens · `}
            {formatarCarga(p.volumes, p.pesoKg)}
          </div>
          {p.fotoPath && <FotoReferencia caminho={p.fotoPath} alt={`Referência de ${p.cliente}`} />}
          {p.observacao && <div className="obs">📌 {p.observacao}</div>}
          <span className={`estado ${p.status}`}>
            {ICONE_STATUS[p.status]} {TEXTO_STATUS[p.status]}
          </span>

          {/* Rota fechada é histórico: sem botão de confirmar, senão o registro
              de entrega nasceria depois do fechamento e o relatório do dia
              mudaria sozinho. Para voltar a entregar, reabra a rota. */}
          {!rotaFechada && (p.status === 'pendente' || p.status === 'trilha') && (
            <div className="acoes">
              {p.telefone && (
                <>
                  <a href={linkLigacao(p.telefone)}>📞 Ligar</a>
                  {/* WhatsApp, aviso e recibo só em CELULAR: a importação usa o
                      fixo quando não há celular, e o wa.me para um fixo abria
                      uma conversa que não chega — com o app gravando "avisado"
                      e "recibo enviado" para quem nunca pôde receber. */}
                  {podeTerWhatsApp(p.telefone) && (
                  <a href={linkWhatsApp(p.telefone)} target="_blank" rel="noreferrer">
                    💬 WhatsApp
                  </a>
                  )}
                  {/* Aviso com a janela estimada — o que evita o "ausente".
                      Só na automatizada: a janela sai da ORDEM do app, e na
                      própria ela prometeria um horário que ninguém calculou.
                      A janela é RECALCULADA NO TOQUE, não na renderização: a
                      lista pode ficar horas na tela sem re-renderizar (só
                      snapshot ou interação provocam isso), e um "chego entre
                      8h30 e 9h50" enviado às 10h30 é pior que nenhum aviso. O
                      href do render é só o valor inicial, para o link funcionar
                      de qualquer forma. */}
                  {modo === 'automatizada' && !p.excecao && podeTerWhatsApp(p.telefone) && (
                  <a
                    className={`avisar${p.avisadoEm ? ' feito' : ''}`}
                    href={linkWhatsApp(p.telefone, mensagemDaParada(p))}
                    target="_blank"
                    rel="noreferrer"
                    onClick={(evento) => {
                      evento.currentTarget.href = linkWhatsApp(p.telefone!, mensagemDaParada(p));
                      if (rota && p.pedidoId) registrarAviso(rota, p.pedidoId);
                    }}
                  >
                    {p.avisadoEm ? `✔ Avisado ${horaCurta(p.avisadoEm)}` : '📣 Avisar chegada'}
                  </a>
                  )}
                </>
              )}
              {/* Navegar precisa de ponto. Na rota própria, só até local
                  CONFIRMADO: navegar até o endereço velho é o erro que ela evita. */}
              {!p.excecao && (modo === 'automatizada' || p.localConfirmado) && (
                <button className="navegar" onClick={() => setNavegandoPara(p.pedidoId ?? null)}>
                  🧭 Navegar{p.status === 'trilha' ? ' e mapear' : ''}
                </button>
              )}
              {/* Confirmar deixou de gravar direto: abre o comprovante, onde o
                  nome de quem recebeu é perguntado com a pessoa na frente. */}
              <button
                className="confirmar"
                onClick={() =>
                  p.pedidoId && setComprovanteDe({ pedidoId: p.pedidoId, resultado: 'entregue' })
                }
              >
                ✔ Confirmar entrega
              </button>
              <button
                className="insucesso-botao"
                onClick={() =>
                  setInsucessoAberto(insucessoAberto === p.pedidoId ? null : (p.pedidoId ?? null))
                }
              >
                ✖ Registrar insucesso
              </button>
              {insucessoAberto === p.pedidoId && comprovanteAtual?.pedidoId !== p.pedidoId && (
                <div className="motivos">
                  {MOTIVOS_INSUCESSO.map((m) => (
                    <button
                      key={m.resultado}
                      onClick={() =>
                        p.pedidoId &&
                        setComprovanteDe({ pedidoId: p.pedidoId, resultado: m.resultado })
                      }
                    >
                      {m.rotulo}
                    </button>
                  ))}
                </div>
              )}
              {comprovanteAtual && comprovanteAtual.pedidoId === p.pedidoId && (
                <Comprovante
                  resultado={comprovanteAtual.resultado}
                  nomeCliente={p.cliente}
                  localAConfirmar={!p.localConfirmado && !p.entregaEmOutroLocal}
                  outrasNotas={
                    rota && p.pedidoId
                      ? outrasNotasDaCliente([...rota.paradas, ...(rota.excecoes ?? [])], p.pedidoId).map(
                          (n) => n.numeroNota ?? n.pedidoId,
                        )
                      : []
                  }
                  aoConfirmar={({ recebidoPor, foto, marcarLocal, juntas }) =>
                    resolver(p.pedidoId, comprovanteAtual.resultado, { recebidoPor, foto, marcarLocal, juntas })
                  }
                  aoCancelar={() => {
                    if (p.pedidoId) cancelarConfirmacao(p.pedidoId);
                    setComprovanteDe(null);
                  }}
                />
              )}
            </div>
          )}

          {/* O que ficou registrado, no proprio card: e o que o motorista
              confere antes de mandar o recibo, e o que ele mostra ao cliente
              se houver duvida na hora. */}
          {p.status === 'entregue' && (p.recebidoPor || p.confirmadaEm) && (
            <div className="recebido-por">
              ✔ Entregue{p.confirmadaEm ? ` ${horaCurta(p.confirmadaEm)}` : ''}
              {p.recebidoPor ? ` · recebido por ${p.recebidoPor}` : ' · sem nome anotado'}
            </div>
          )}

          {/* Recibo ao cliente, depois de confirmada. É o que dá força ao
              comprovante: a cópia fica no celular DELE, com data, fora do nosso
              alcance. O WhatsApp entrega quando ele pegar sinal — não exige que
              esteja online agora, o que importa numa base 1/5 rural. */}
          {/* Vale TAMBÉM em rota fechada. Mandar o recibo não muda registro
              nenhum — só comunica um fato já gravado —, e esquecer de mandar
              antes de fechar não pode custar o recibo do cliente. */}
          {p.status === 'entregue' && podeTerWhatsApp(p.telefone) && (
            <a
              className={`recibo${p.reciboEnviadoEm ? ' feito' : ''}`}
              href={linkWhatsApp(p.telefone, mensagemDoRecibo(p))}
              target="_blank"
              rel="noreferrer"
              onClick={(evento) => {
                evento.currentTarget.href = linkWhatsApp(p.telefone!, mensagemDoRecibo(p));
                if (rota && p.pedidoId) registrarRecibo(rota, p.pedidoId);
              }}
            >
              {p.reciboEnviadoEm
                ? `✔ Recibo enviado ${horaCurta(p.reciboEnviadoEm)}`
                : '🧾 Mandar recibo ao cliente'}
            </a>
          )}

          {(p.status === 'entregue' || p.status === 'insucesso') &&
            p.clienteId &&
            dossies[p.clienteId]?.cliente && (
              <>
                <button
                  className="dossie-toggle"
                  onClick={() =>
                    setDossieAberto(dossieAberto === p.pedidoId ? null : (p.pedidoId ?? null))
                  }
                >
                  📋 {dossieAberto === p.pedidoId ? 'Fechar dossiê do local' : 'Dossiê do local'}
                </button>
                {dossieAberto === p.pedidoId && (
                  <DossieLocal cliente={dossies[p.clienteId]!.cliente!} />
                )}
              </>
            )}
        </article>
      ))}

      {/* Fechar fica DEPOIS de tudo, no fim da rolagem: é o último ato do dia, e
          longe do polegar que está confirmando entregas. */}
      {rota && !rotaFechada && (
        <button className="fechar-rota" onClick={fechar}>
          🏁 Fechar esta rota
        </button>
      )}
      {rota && rotaFechada && paradasPorResolver(rota) > 0 && (
        <button className="reabrir-rota" onClick={reabrir}>
          ↺ Reabrir rota
        </button>
      )}
      {/* De novo no fim: na volta é aqui que ele está, fechando a rota. */}
      <ChecklistVeicular texto="Voltou? Checklist do veículo" />
      </>
      )}

      <footer className="rodape">Offline-first · dados sincronizam ao reencontrar rede</footer>
    </div>
  );
}
