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
  type GeoPonto,
  type ItemPedido,
  type ResultadoEntrega,
} from '@rota/shared';
import { Mapa } from './Mapa';
import { LimiteDeErro } from './LimiteDeErro';
import { Login } from './Login';
import { Navegacao } from './Navegacao';
import { DossieLocal, FotoReferencia } from './DossieLocal';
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
  fecharRota,
  novoIdDeEntrega,
  paradasEfetivas,
  posicaoAtual,
  reabrirRota,
  registrarAviso,
  registrarRecibo,
  registrarResultado,
} from './servicoEntrega';
import {
  AVISO_ROTA_FECHADA,
  excecoesPorResolver,
  paradasPorResolver,
  rotaAceitaConfirmacao,
  separarRotas,
  type AbaRota,
} from './rotaAtiva';
import { dispararProcessamento, ordemSugerida, reconciliarRota } from './servicoMapeamento';
import {
  descartarComprovanteGuardado,
  guardarComprovante,
  processarFilaComprovantes,
  processarFilaFotos,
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
  coordenada: GeoPonto;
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
  const [abaRota, setAbaRota] = useState<AbaRota>('abertas');
  const [rotaEscolhidaId, setRotaEscolhidaId] = useState<string | null>(null);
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
    retomar();
    window.addEventListener('online', retomar);
    return () => window.removeEventListener('online', retomar);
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
        ? rota.paradas.map((p, i) => {
            const cliente = dossies[p.clienteId]?.cliente ?? null;
            return {
              // O número do PDF, gravado na publicação: a posição muda quando
              // um pedido cancelado sai do meio da rota.
              ordem: p.numero ?? i + 1,
              cliente: p.nome,
              endereco: p.endereco,
              // O do cliente primeiro: o do romaneio sem telefone ganha um do
              // Admin Estoque depois que a rota já estava aqui.
              telefone: telefoneDaParada(p.telefone, cliente?.telefone) ?? '',
              coordenada: p.coordenada,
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
          })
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

  /**
   * Fechar é decisão dele, a qualquer momento — mas com o número na frente:
   * "fechar com 4 por entregar" é uma escolha diferente de "fechar tudo feito",
   * e o aviso tem de dizer qual das duas ele está tomando.
   */
  function fechar() {
    if (!rota) return;
    const faltam = paradasPorResolver(rota);
    const excecoes = excecoesPorResolver(rota);
    const texto =
      faltam > 0
        ? `Fechar a rota com ${faltam} parada(s) POR ENTREGAR?\n\n` +
          'Elas ficam sem registro de entrega e o Admin Estoque vai ter de resolver. ' +
          'A rota vai para o histórico — você pode reabrir depois, se foi engano.'
        : excecoes > 0
          ? `Fechar a rota? As paradas foram resolvidas; as ${excecoes} exceção(ões) sem ponto ` +
            'recebem a baixa no escritório — diga lá o que foi entregue.'
          : 'Fechar a rota? Tudo foi resolvido. Ela vai para o histórico, na aba Fechadas.';
    if (!window.confirm(texto)) return;
    fecharRota(rota.id);
    setAbaRota('fechadas');
    setRotaEscolhidaId(rota.id);
  }

  function reabrir() {
    if (!rota) return;
    if (!window.confirm('Reabrir esta rota e voltar a entregar?')) return;
    reabrirRota(rota.id);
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
  /** Confirmações em andamento — o await do GPS abre janela para toque duplo. */
  const confirmandoRef = useRef<Set<string>>(new Set());

  /**
   * Devolve SE o resultado foi registrado. O retorno existe para a navegação:
   * cancelar a guarda de distância tem de deixar o motorista ONDE ESTAVA, com
   * o comprovante preenchido — fechar a tela num cancelamento foi bug real.
   */
  async function resolver(
    pedidoId: string | undefined,
    resultado: ResultadoEntrega,
    comprovante: { recebidoPor?: string | null; foto?: Blob | null } = {},
    leituraDaTela: LeituraGps | null = null,
  ): Promise<boolean> {
    if (!rota || !pedidoId || !usuario) return false;
    // Paradas EFETIVAS: a confirmação de milissegundos atrás ainda não voltou
    // no snapshot da tela (ver `remendos.ts`).
    const parada = paradasEfetivas(rota).find((p) => p.pedidoId === pedidoId);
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
    if (confirmandoRef.current.has(pedidoId)) return false;
    confirmandoRef.current.add(pedidoId);
    const entregaId = novoIdDeEntrega();
    // A foto vai para a fila do aparelho JÁ, em paralelo com o GPS da guarda —
    // a espera dela some dentro da do GPS. O registro só leva o caminho se ela
    // estiver guardada: ele é imutável e não aceitaria corrigir depois.
    const gravandoFoto = comprovante.foto ? guardarComprovante(entregaId, comprovante.foto) : null;
    // Recusa do OPFS é tratada adiante (prazo/descarte); isto só evita o
    // "unhandled rejection" enquanto a guarda de distância espera o GPS.
    gravandoFoto?.catch(() => undefined);
    let fotoNoRegistro = false;
    try {
      // Destino "a mapear" tem pin sabidamente grosseiro (aproximado no
      // município): cobrar distância dele seria alarme falso em toda entrega.
      const pinConfiavel =
        paradas.find((pt) => pt.pedidoId === pedidoId)?.status !== 'trilha';
      // Posição do REGISTRO. Sem guarda (destino "a mapear") não há espera de
      // GPS — e não ganha uma: vale a leitura que a tela já tem, se recente.
      let posicao = posicaoParaRegistro(leituraDaTela ?? posicaoLista, Date.now());
      if (pinConfiavel) {
        const lida = await posicaoAtual();
        // A MESMA leitura da guarda vai para o registro. Antes ele lia o GPS de
        // novo DEPOIS de gravar a rota (até 8 s), e o app morto nessa janela —
        // o Android mata o PWA ao abrir o WhatsApp do recibo — perdia o registro.
        posicao = lida ?? posicao;
        // Pin confirmado em campo manda sobre a coordenada da publicação — a
        // MESMA precedência da navegação e do mapa. Medir contra o pin velho
        // acusaria distância errada justamente no cliente recém-corrigido.
        const referencia =
          dossies[parada.clienteId]?.cliente?.coordenada ?? parada.coordenada;
        const distancia = lida ? distanciaEmMetros(lida, referencia) : null;
        if (distancia != null && distancia > LIMIAR_GUARDA_M) {
          const acao =
            resultado === 'entregue' ? 'Confirmar a entrega' : 'Registrar o insucesso';
          if (
            !window.confirm(
              `Você está a ${formatarDistancia(distancia)} do ponto deste cliente.\n\n` +
                `${acao} mesmo assim?`,
            )
          ) {
            return false;
          }
        }
      }
      // Estourado o prazo, a entrega segue SEM foto e o motorista é avisado:
      // travar a confirmação na porta por causa da foto é pior.
      const fotoGuardada = gravandoFoto ? await comPrazo(gravandoFoto, PRAZO_FOTO_MS) : false;
      // Relida DEPOIS das esperas: confirmações dentro dessa janela partiam do
      // mesmo array e a segunda desfazia a primeira. A tela pode ainda não ter
      // a confirmação de agora há pouco — `paradasEfetivas` tem.
      const rotaAgora = rotaAtualRef.current;
      if (!rotaAgora || rotaAgora.id !== rota.id) return false;
      const paradaAgora = paradasEfetivas(rotaAgora).find((p) => p.pedidoId === pedidoId);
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
      if (fotoGuardada) void processarFilaComprovantes();
      else if (comprovante.foto) setFotoNaoGuardada(true);
      // Só fecha o comprovante DESTA parada. Fechar qualquer um apagava o da
      // parada seguinte, aberto e preenchido (nome digitado, foto tirada)
      // enquanto esta esperava o GPS — duas clientes na mesma casa.
      setInsucessoAberto(fecharSeForDaParada(pedidoId));
      setComprovanteDe(fecharSeForDaParada(pedidoId));
      return true;
    } finally {
      confirmandoRef.current.delete(pedidoId);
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

  // O componente Mapa recria o MapLibre quando as props mudam de identidade;
  // os snapshots de dossiê renovam `paradas` a cada chegada, então os pontos
  // só devem trocar de identidade quando algo visível no mapa mudar de fato.
  // O pedidoId ENTRA na chave. Sem ele, duas rotas com o mesmo cliente, mesma
  // posição e mesmo status davam a MESMA chave — e o memo devolvia os pontos da
  // rota anterior, com os pedidoIds antigos. Tocar no marcador chamaria um
  // pedidoId que não existe na rota aberta, e a navegação não abria. Produção
  // tem exatamente esse caso: duas rotas do mesmo dia com a mesma parada.
  const chavePontos = paradas
    .map((p) => `${p.pedidoId}:${p.ordem}:${p.status}:${p.coordenada.lat},${p.coordenada.lng}`)
    .join('|');
  const pontosMapa = useMemo(
    () =>
      paradas.map((p) => ({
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
    (porProximidade || rotaEmExecucao) && !navegandoPara,
  );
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
  const paradasNaTela = useMemo(() => {
    if (!porProximidade) return paradasFiltradas.map((p) => ({ ...p, distanciaM: null }));
    return ordemEstrada
      ? aplicarOrdemSugerida(paradasFiltradas, ordemEstrada, posicao)
      : ordenarPorProximidade(paradasFiltradas, posicao);
  }, [paradasFiltradas, porProximidade, ordemEstrada, posicao]);
  /**
   * O GPS distingue mesmo a 1ª da 2ª? `watchPosition` entrega primeiro uma
   * posição de rede (±km em zona rural) e só depois refina — nesse intervalo a
   * ordem sai embaralhada com cara de certa. Só vale para a linha reta: a
   * ordem por estrada vem do OSRM, que já parte da posição enviada.
   */
  const incerta = useMemo(
    () => !ordemEstrada && ordemIncerta(paradasNaTela, posicaoLista?.precisaoM ?? null),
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
        coordenada: dossies[p.clienteId]?.cliente?.coordenada ?? p.coordenada,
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
        aoResolver={(pedidoId, resultado, comprovante, leituraDaTela) =>
          resolver(pedidoId, resultado, comprovante ?? {}, leituraDaTela ?? null)
        }
        aoFechar={() => setNavegandoPara(null)}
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
          mostrar as paradas do dia. */}
      {rota &&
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
      {rota && paradaFocada != null && paradas[paradaFocada] && (
        <div className="foco-trecho">
          Mostrando o caminho até a <strong>PARADA {String(paradas[paradaFocada]!.ordem).padStart(2, '0')}</strong>{' '}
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
      {porProximidade && (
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
        <div className="vazio-filtro">Nenhuma parada neste filtro.</div>
      )}

      {paradasNaTela.map((p) => (
        <article key={p.ordem} className={`parada${p.status === 'trilha' ? ' rural' : ''}`}>
          <div className="ordem">
            PARADA {String(p.ordem).padStart(2, '0')}
            {/* Botão de verdade, com rótulo: antes o clique estava no texto
                "PARADA 05", sem nada indicando que era tocável — a função
                existia e ninguém achava. */}
            {(() => {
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
                  <a href={linkWhatsApp(p.telefone)} target="_blank" rel="noreferrer">
                    💬 WhatsApp
                  </a>
                  {/* Aviso com a janela estimada — o que evita o "ausente".
                      A janela é RECALCULADA NO TOQUE, não na renderização: a
                      lista pode ficar horas na tela sem re-renderizar (só
                      snapshot ou interação provocam isso), e um "chego entre
                      8h30 e 9h50" enviado às 10h30 é pior que nenhum aviso. O
                      href do render é só o valor inicial, para o link funcionar
                      de qualquer forma. */}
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
                </>
              )}
              <button className="navegar" onClick={() => setNavegandoPara(p.pedidoId ?? null)}>
                🧭 Navegar{p.status === 'trilha' ? ' e mapear' : ''}
              </button>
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
                  aoConfirmar={({ recebidoPor, foto }) =>
                    resolver(p.pedidoId, comprovanteAtual.resultado, { recebidoPor, foto })
                  }
                  aoCancelar={() => setComprovanteDe(null)}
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
          {p.status === 'entregue' && p.telefone && (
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

      {/* Exceções: sem ponto no mapa, fora da ordem — estão no caminhão e no PDF.
          O app não as confirma (a baixa é no escritório), mas não pode fingir
          que não existem: a rota com só exceções aparecia com "0 paradas". */}
      {rota && (rota.excecoes ?? []).length > 0 && (
        <section className="excecoes-rota">
          <h3>Exceções — sem ponto no mapa ({(rota.excecoes ?? []).length})</h3>
          <p>Fora da ordem: encaixe no caminho. A baixa destas é dada no escritório.</p>
          <ul>
            {(rota.excecoes ?? []).map((e, i) => {
              const telefone = telefoneDaParada(e.telefone, dossies[e.clienteId]?.cliente?.telefone);
              return (
                <li key={e.pedidoId}>
                  <strong>E{e.numero ?? i + 1}</strong> · {e.nome} — {e.endereco}
                  {telefone && (
                    <>
                      {' '}
                      · <a href={linkLigacao(telefone)}>ligar</a>
                    </>
                  )}
                  {(e.status === 'entregue' || e.status === 'insucesso') &&
                    ` · ${e.status === 'entregue' ? 'entregue' : 'não entregue'}`}
                </li>
              );
            })}
          </ul>
        </section>
      )}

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
      </>
      )}

      <footer className="rodape">Offline-first · dados sincronizam ao reencontrar rede</footer>
    </div>
  );
}
