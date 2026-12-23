import { useEffect, useMemo, useRef, useState } from 'react';
import type { StyleSpecification } from 'maplibre-gl';
import { gravarUltimaMarcacao } from './modoRota';
import {
  decodificarPolyline,
  distanciaAoTracadoEmMetros,
  deslocamentoDizDirecao,
  formatarHora,
  distanciaEmMetros,
  linkWhatsApp,
  mensagemDeChegada,
  paradaPrecisaConfirmarLocal,
  paradaPrecisaMapear,
  pontoDoEnderecoAntes,
  rumoEmGraus,
  telefoneDaParada,
  pontoDaParada,
  podeTerWhatsApp,
  type ParametrosAviso,
  type GeoPonto,
  type ParadaRota,
  type ParametrosTrilha,
  type ResultadoEntrega,
  type Rota,
} from '@rota/shared';
import { MapaNavegacao, type OutraParada } from './MapaNavegacao';
import { LimiteDeErro } from './LimiteDeErro';
import { DossieLocal } from './DossieLocal';
import { Comprovante } from './Comprovante';
import { outrasNotasDaCliente } from './mesmaCliente';
import { foraDoTracado, INTERVALO_RECALCULO_MS, LEITURAS_PARA_DESVIO } from './desvio';
import { useWakeLock } from './useWakeLock';
import { usePosicao, type LeituraGps } from './usePosicao';
import { useCompartilharPosicao } from './useCompartilharPosicao';
import { useBussola } from './useBussola';
import { GravadorTrilha } from './gravadorTrilha';
import { apagarGravacao, guardarGravacao, lerGravacao } from './gravacaoGuardada';
import { confirmarPin, recalcularTracado, salvarTrilhaBruta } from './servicoMapeamento';
import { registrarAviso, registrarChegada } from './servicoEntrega';
import { criarDetectorChegada, PRECISAO_MAXIMA_CHEGADA_M } from './chegada';
import { formatarDistancia } from './formato';
import { indicesDasParadas, trechoDaParada } from './trechos';
import type { DossieCliente } from './useClientesDaRota';

const MOTIVOS_INSUCESSO: Array<{ resultado: ResultadoEntrega; rotulo: string }> = [
  { resultado: 'ausente', rotulo: 'Ausente' },
  { resultado: 'nao_localizado', rotulo: 'Não localizado' },
  { resultado: 'recusa', rotulo: 'Recusa' },
];

/**
 * Navegação por parada (RF-17, seção 11.3) com o modo trilha por cima:
 * — na malha conhecida o app segue a polyline planejada (pré-calculada na
 *   publicação — em campo não há chamada de rota);
 * — a ~100 m do pontoEntrada da trilha aprendida, handoff: a trilha vira o
 *   guia, com seta de direção e distância em linha reta até o pin;
 * — a ~30 m do pin (ou no toque em CHEGUEI), o cartão de chegada: confirmar
 *   pin quando o destino ainda não é mapeado (RF-07, encerra a gravação),
 *   depois entrega ou insucesso (RF-18).
 * Destino sem pin confirmado grava trilha automaticamente (seção 11.1);
 * destino já mapeado pode regravar pelo botão (reaprendizado, RF-09).
 */
export function Navegacao({
  rota,
  parada,
  dossie,
  uid,
  estilo,
  estiloKey,
  parametros,
  parametrosAviso,
  aoResolver,
  aoCancelarConfirmacao,
  aoFechar,
  outrasParadas,
  aoTrocarParada,
}: {
  rota: { id: string } & Rota;
  parada: ParadaRota;
  /** Demais paradas por entregar, para trocar de destino pelo mapa. */
  outrasParadas: OutraParada[];
  aoTrocarParada: (pedidoId: string) => void;
  dossie: DossieCliente | null;
  uid: string;
  estilo: StyleSpecification;
  /** Identidade do estilo. Muda só se o mapa embarcado for instalado no meio
   * da navegação (raro): força o MapaNavegacao a remontar com o mapa offline
   * em vez de ficar preso no basemap online que falha ao sair do sinal. */
  estiloKey: string;
  /** Voltar do comprovante com a confirmação ainda esperando o GPS: desiste dela. */
  aoCancelarConfirmacao?: (pedidoId: string) => void;
  aoResolver: (
    pedidoId: string,
    resultado: ResultadoEntrega,
    comprovante?: { recebidoPor?: string | null; foto?: Blob | null; marcarLocal?: boolean; juntas?: boolean },
    /** A leitura do `watchPosition` desta tela: vira a posição do registro
     * quando a confirmação não espera o GPS (destino "a mapear"). */
    leituraDaTela?: LeituraGps | null,
  ) => boolean | Promise<boolean>;
  aoFechar: () => void;
  /** Parâmetros de trilha já mesclados de config/geral (seção 11). */
  parametros: ParametrosTrilha;
  /** Redação do aviso ao cliente, mesclada de config/geral (seção 11.8). */
  parametrosAviso: ParametrosAviso;
}) {
  const cliente = dossie?.cliente ?? null;
  const trilha = dossie?.trilha ?? null;
  const telefone = telefoneDaParada(parada.telefone, cliente?.telefone);
  // Entrega no local escolhido pelo escritório (8.4) é ESSE ponto, não a casa
  // da cliente: navegar até o pin dela levava ao lugar errado.
  const pinDoCliente = pontoDaParada(parada, cliente);
  // Destino sem ponto confiável (rural/aproximado) grava trilha sozinho e pede
  // o pin no CHEGUEI — o caminho de terra que o mapa não tem. Sem o doc do
  // cliente (cache frio) vale a flag da rota publicada.
  const precisaMapear =
    !parada.entregaEmOutroLocal && paradaPrecisaMapear(parada.precisaMapear, cliente?.statusMapeamento);
  // Local ainda não confirmado em campo — também o urbano achado pelo endereço,
  // que pode ser a casa antiga. Não chega sozinho no ponto (ver a chegada) e é
  // marcado pela ENTREGA, no comprovante, pela mesma regra da lista: só
  // entregue, só GPS bom. Não ganha o passo do pin: o pin obrigatório antes de
  // qualquer resultado fazia o "não localizado" no endereço velho gravar o
  // endereço velho como verdade.
  const precisaConfirmar =
    !parada.entregaEmOutroLocal &&
    paradaPrecisaConfirmarLocal(parada.precisaMapear, cliente?.statusMapeamento);

  useWakeLock(true);
  const { leitura, erro: erroGps } = usePosicao(true);
  // O Admin Estoque acompanha a posicao enquanto a rota corre. Consome a leitura
  // que esta tela ja tem — nao liga GPS proprio — e para sozinho quando a rota
  // conclui.
  useCompartilharPosicao({ id: rota.id, status: rota.status }, leitura, uid);
  const bussola = useBussola();

  // Gravação (seção 11.1): automática quando falta o pin; manual no botão.
  const gravadorRef = useRef<GravadorTrilha | null>(null);
  const [gravando, setGravando] = useState(false);
  const [pontosGravados, setPontosGravados] = useState(0);
  useEffect(() => {
    // A gravação desta parada que a página morta deixou (WhatsApp do aviso)
    // continua — inclusive a manual ("⏺ Gravar caminho").
    if (gravadorRef.current) return;
    if (precisaMapear || lerGravacao(rota.id, parada.pedidoId)) iniciarGravacao();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [precisaMapear]);
  useEffect(() => {
    if (!leitura || !gravando || !gravadorRef.current) return;
    if (gravadorRef.current.registrar(leitura)) {
      setPontosGravados(gravadorRef.current.quantidade);
      guardarGravacao(rota.id, parada.pedidoId, gravadorRef.current.estado);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leitura]);

  function iniciarGravacao() {
    gravadorRef.current = new GravadorTrilha(parametros, lerGravacao(rota.id, parada.pedidoId));
    setPontosGravados(gravadorRef.current.quantidade);
    setGravando(true);
  }

  // Rumo do aparelho: bússola → rumo do GPS → deslocamento entre leituras.
  const anteriorRef = useRef<GeoPonto | null>(null);
  const [rumoDeslocamento, setRumoDeslocamento] = useState<number | null>(null);
  useEffect(() => {
    if (!leitura) return;
    const anterior = anteriorRef.current;
    if (!anterior) {
      anteriorRef.current = leitura;
      return;
    }
    // O limiar acompanha a PRECISAO do aparelho: com +-20 m, duas leituras do
    // motorista parado diferem mais que 5 m so de ruido, e o rumo saia
    // aleatorio — a seta girando com o carro parado. Como este e o ultimo
    // fallback (sem bussola e sem rumo do GPS), o caso ruim e justamente o
    // aparelho parado em iOS.
    if (deslocamentoDizDirecao(distanciaEmMetros(anterior, leitura), leitura.precisaoM)) {
      setRumoDeslocamento(rumoEmGraus(anterior, leitura));
      anteriorRef.current = leitura;
    }
  }, [leitura]);
  const rumoAparelho = bussola ?? leitura?.rumoGps ?? rumoDeslocamento;

  const distanciaAoPin = leitura ? distanciaEmMetros(leitura, pinDoCliente) : null;
  const rumoAoPin = leitura ? rumoEmGraus(leitura, pinDoCliente) : null;

  // Handoff (seção 11.3): entrar no raio do pontoEntrada liga o modo trilha
  // e ele fica ligado — afastar-se da entrada seguindo a trilha é o esperado.
  const [modoTrilha, setModoTrilha] = useState(false);
  useEffect(() => {
    if (modoTrilha || !trilha || !leitura) return;
    if (distanciaEmMetros(leitura, trilha.pontoEntrada) <= parametros.raioHandoffM) {
      setModoTrilha(true);
      navigator.vibrate?.(80);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leitura, trilha, modoTrilha]);

  // Chegada (RF-18): raio de ~30 m ou toque manual em CHEGUEI.
  //
  // Local NÃO confirmado não chega sozinho: o pin é o ponto do ENDEREÇO, que
  // pode ser a casa antiga. Chegar sozinho ali abria o passo do pin com o GPS
  // daquela porta — e um toque apressado gravava a casa errada como verdade.
  // Ali o app só avisa que este é o ponto do endereço; quem diz "cheguei" é ele.
  const [chegou, setChegou] = useState(false);
  const [noPontoDoEndereco, setNoPontoDoEndereco] = useState(false);
  useEffect(() => {
    if (chegou || distanciaAoPin == null || !leitura) return;
    // Leitura de rede (±1–3 km) "dentro" do raio de 30 m é coincidência, não
    // chegada — a mesma régua do detector gravado (chegada.ts).
    if (leitura.precisaoM > PRECISAO_MAXIMA_CHEGADA_M) return;
    if (distanciaAoPin <= parametros.raioChegadaM) {
      if (precisaConfirmar) {
        if (!noPontoDoEndereco) navigator.vibrate?.(80);
        setNoPontoDoEndereco(true);
        return;
      }
      setChegou(true);
      navigator.vibrate?.([120, 60, 120]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [distanciaAoPin, chegou, precisaConfirmar]);

  /**
   * Chegada GRAVADA (seção 11.9) — diferente do `chegou` da tela: aquele é UI
   * (30 m, dispara no primeiro contato); este exige permanência a 100 m por
   * 30 s e vira `chegouEm` na parada — o carimbo que separa viagem de
   * atendimento na produtividade. Um detector por parada: a tela remonta por
   * `key={pedidoId}`, então o ref zera junto, que é o comportamento certo.
   */
  const detectorChegadaRef = useRef(criarDetectorChegada());
  useEffect(() => {
    if (!leitura) return;
    if (parada.status !== 'em_rota' || parada.chegouEm) return;
    // Local a confirmar: o pin é o ponto do ENDEREÇO, que pode ser a casa
    // antiga. Parado ali perguntando a um vizinho, a "chegada" ficava gravada
    // — e a verdadeira, mais adiante, nunca a substituía. Aqui quem diz que
    // chegou é o CHEGUEI.
    if (precisaConfirmar) return;
    if (detectorChegadaRef.current.registrar(distanciaAoPin, leitura.precisaoM, Date.now())) {
      registrarChegada(rota, parada.pedidoId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leitura]);

  // Ajuste do pin (RF-07): marcador arrastável a partir da posição atual.
  const [pinAjustado, setPinAjustado] = useState<GeoPonto | null>(null);
  /** Precisão da leitura que deu o pin sugerido; null = o motorista arrastou
   * (o pin é dele, e não se mexe mais sozinho). */
  const [precisaoDoPin, setPrecisaoDoPin] = useState<number | null>(null);
  const [pinConfirmado, setPinConfirmado] = useState(false);
  /** Tocou "não achei a casa": esta parada não marca local nenhum — nem pelo
   * pin, nem pela entrega (o comprovante vinha com "estou na porta" marcado e
   * gravava como verdade o ponto da estrada onde ele entregou à vizinha). */
  const [seguiuSemMarcar, setSeguiuSemMarcar] = useState(false);
  const ajustandoPin = chegou && precisaMapear && !pinConfirmado;
  // A sugestão SEGUE a melhor leitura até ter uma boa (≤ `precisaoMaximaM`),
  // e aí congela — não pode perseguir o jitter enquanto o motorista mira o
  // portão. Congelava a PRIMEIRA leitura, qualquer que fosse: com GPS frio ela
  // é a posição de rede (±1–3 km), o mapa rural quase vazio não mostra o erro,
  // e o cliente ficava "mapeado" a quilômetros, para sempre.
  useEffect(() => {
    if (!ajustandoPin || !leitura) return;
    if (pinAjustado && precisaoDoPin === null) return; // arrastado à mão
    const melhor = precisaoDoPin === null || leitura.precisaoM < precisaoDoPin;
    const jaBoa = precisaoDoPin !== null && precisaoDoPin <= parametros.precisaoMaximaM;
    // Congelada, só uma leitura BOA que a DESMENTE a move (mais longe que as
    // duas precisões somadas — a régua de `leituraParaOLocal`): ele parou o
    // carro, tocou CHEGUEI e subiu 150 m a pé até a porta; o pin ficava no
    // carro e virava "mapeado" ali. O jitter, que cabe nas precisões, não move.
    const desmentida =
      jaBoa &&
      pinAjustado !== null &&
      leitura.precisaoM <= parametros.precisaoMaximaM &&
      distanciaEmMetros(pinAjustado, leitura) > precisaoDoPin + leitura.precisaoM;
    if (!pinAjustado || (melhor && !jaBoa) || desmentida) {
      setPinAjustado({ lat: leitura.lat, lng: leitura.lng });
      setPrecisaoDoPin(leitura.precisaoM);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ajustandoPin, leitura]);
  function arrastarPin(p: GeoPonto) {
    setPinAjustado(p);
    setPrecisaoDoPin(null);
  }
  const pinNoMapa = ajustandoPin ? (pinAjustado ?? pinDoCliente) : pinDoCliente;

  // Desvio do traçado (seção 11.6). A DETECÇÃO é geometria pura e roda offline;
  // só o recálculo precisa de rede. Uma vez recalculado, o desvio passa a ser
  // medido contra o traçado novo — senão o app pediria outro a cada leitura.
  const [rerota, setRerota] = useState<{
    polyline: string;
    distanciaKm: number;
    duracaoMin: number;
  } | null>(null);
  const [recalculando, setRecalculando] = useState(false);
  const [erroRerota, setErroRerota] = useState<string | null>(null);
  /** Quando o recálculo foi pedido — a duração dele vale a partir DALI. */
  const rerotaEmRef = useRef(0);
  /**
   * O caminho desta parada — e só dela. A rota publicada é uma polyline do dia
   * inteiro; desenhá-la aqui mostra um emaranhado em vez da estrada até este
   * cliente. O recorte usa as mesmas emendas do mapa de visão geral.
   *
   * Isso também afina a detecção de desvio: comparar a posição com a rota
   * INTEIRA dava "estou no traçado" por estar perto de qualquer perna do dia.
   * Contra o trecho certo, o desvio passa a significar algo — e navegar fora da
   * ordem passa a ser detectado como desvio, que é justamente quando pedir uma
   * rota nova a partir de onde o motorista está faz mais sentido.
   */
  const indiceDaParada = rota.paradas.findIndex((p) => p.pedidoId === parada.pedidoId);
  // Chave estável: cada snapshot da rota (confirmação, aviso) devolve um array
  // `paradas` NOVO, e depender da identidade dele refaria o recorte de 1200
  // vértices a cada escrita. O que importa é quais paradas são, não o objeto.
  const chaveParadas = rota.paradas.map((p) => p.pedidoId).join('|');
  const pontosTracado = useMemo(() => {
    if (rerota) return decodificarPolyline(rerota.polyline);
    const linha = rota.polylinePlanejada ? decodificarPolyline(rota.polylinePlanejada) : [];
    if (linha.length === 0 || indiceDaParada < 0) return linha;
    const indices = indicesDasParadas(
      linha,
      rota.paradas.map((p) => p.coordenada),
    );
    return trechoDaParada(linha, indices, indiceDaParada);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rerota, rota.polylinePlanejada, chaveParadas, indiceDaParada]);
  // Memorizado: o traçado tem milhares de pontos e a tela re-renderiza por
  // muito mais que leitura de GPS (abrir dossiê, digitar observação).
  const desvioM = useMemo(
    () => (leitura ? distanciaAoTracadoEmMetros(leitura, pontosTracado) : null),
    [leitura, pontosTracado],
  );
  // Perto do destino o traçado acaba e a orientação passa a ser a seta (e a
  // trilha, quando existe): desvio ali é esperado, não é motivo de recálculo.
  const longeDoDestino = distanciaAoPin == null || distanciaAoPin > 400;
  // Posição de rede (±km) "fora do traçado" não é desvio: recalcular a partir
  // dela mandava o motorista por outro caminho e errava o "em uns N minutos"
  // do aviso ao cliente.
  const foraDoCaminho =
    foraDoTracado({
      desvioM,
      precisaoM: leitura?.precisaoM ?? null,
      desvioMinimoM: parametros.desvioMinimoM,
      precisaoMaximaM: PRECISAO_MAXIMA_CHEGADA_M,
    }) &&
    longeDoDestino &&
    !chegou &&
    !modoTrilha;

  const recalcularRef = useRef<() => void>(() => {});
  const [tentativaEm, setTentativaEm] = useState(0);
  recalcularRef.current = () => {
    if (!leitura || recalculando) return;
    setRecalculando(true);
    setErroRerota(null);
    setTentativaEm(Date.now());
    recalcularTracado(rota.id, parada.pedidoId, { lat: leitura.lat, lng: leitura.lng })
      .then((novo) => {
        rerotaEmRef.current = Date.now();
        setRerota(novo);
      })
      .catch((erro: unknown) =>
        setErroRerota(erro instanceof Error ? erro.message : 'Não deu para recalcular'),
      )
      .finally(() => setRecalculando(false));
  };

  // Dispara sozinho depois de LEITURAS SEGUIDAS fora do traçado — um salto de
  // GPS não pode acordar o OSRM à toa —, no máximo a cada 15 s, e só
  // com rede: offline a chamada só queimaria bateria.
  const forasSeguidosRef = useRef(0);
  useEffect(() => {
    if (!foraDoCaminho) {
      forasSeguidosRef.current = 0;
      return;
    }
    forasSeguidosRef.current += 1;
    if (forasSeguidosRef.current < LEITURAS_PARA_DESVIO) return;
    if (!navigator.onLine || recalculando) return;
    if (tentativaEm && Date.now() - tentativaEm < INTERVALO_RECALCULO_MS) return;
    recalcularRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [foraDoCaminho, leitura]);

  const [perguntaReaprendizado, setPerguntaReaprendizado] = useState(false);
  useEffect(() => {
    if (chegou && gravando && !precisaMapear) setPerguntaReaprendizado(true);
  }, [chegou, gravando, precisaMapear]);

  function encerrarGravacao(salvar: boolean) {
    const gravacao = gravadorRef.current?.finalizar();
    gravadorRef.current = null;
    apagarGravacao(rota.id, parada.pedidoId);
    setGravando(false);
    setPerguntaReaprendizado(false);
    if (salvar && gravacao && gravacao.pontos.length >= 2) {
      salvarTrilhaBruta({ clienteId: parada.clienteId, rotaId: rota.id, uid, ...gravacao });
    }
  }

  function confirmarPinAqui() {
    confirmarPin(parada.clienteId, pinNoMapa, uid, pontoDoEnderecoAntes(cliente));
    // A entrega seguinte perto daqui pergunta "mesma casa?" também por este pin.
    gravarUltimaMarcacao({ clienteId: parada.clienteId, nome: parada.nome, ponto: pinNoMapa, emMs: Date.now() });
    encerrarGravacao(true);
    setPinConfirmado(true);
  }

  /**
   * Saída SEMPRE à mão: sem GPS, ou porque não achou a casa ("não localizado").
   * Confirmar o pin aqui gravaria como verdade um ponto que não é a casa dela —
   * e o app nunca mais pediria para mapear. Sem pin, o local continua a
   * confirmar e é pedido de novo na próxima visita.
   *
   * O caminho gravado vai FORA: é o rastro de quem não achou a casa, e salvo
   * ele virava a trilha ativa da cliente ("TRECHO APRENDIDO — SIGA A TRILHA"
   * pela estrada errada, desativando a boa). E a entrega que vier depois não
   * marca o local (ver `seguiuSemMarcar`).
   */
  function seguirSemPin() {
    encerrarGravacao(false);
    setSeguiuSemMarcar(true);
    setPinConfirmado(true);
  }

  const [insucessoAberto, setInsucessoAberto] = useState(false);
  /**
   * Passo do comprovante ANTES de resolver — o mesmo da lista de cards. Sem
   * ele aqui, confirmar de dentro da navegação (o caminho de quem acabou de
   * chegar, que é o normal) pulava a pergunta de quem recebeu e a foto: o
   * comprovante existia só para quem confirmasse pela lista.
   */
  const [comprovanteDe, setComprovanteDe] = useState<ResultadoEntrega | null>(null);
  async function resolver(
    resultado: ResultadoEntrega,
    comprovante: { recebidoPor?: string | null; foto?: Blob | null; marcarLocal?: boolean; juntas?: boolean } = {},
  ) {
    // ESPERA o resolver do pai (ele aguarda o GPS e pode abrir a guarda de
    // distância) e SÓ FECHA SE REGISTROU. Cancelar a guarda deixa o motorista
    // onde estava, com o comprovante preenchido na tela — e a gravação de
    // trilha, se houver, continua rodando: descartá-la num cancelamento seria
    // perder o rastro por uma pergunta.
    const registrou = await aoResolver(parada.pedidoId, resultado, comprovante, leitura);
    if (!registrou) return;
    if (gravando) encerrarGravacao(false);
    aoFechar();
  }

  // Fechar no meio de uma gravação descarta o rastro — nunca em silêncio.
  function fechar() {
    if (!confirmarDescarteDaGravacao('Fechar')) return;
    // Descartada de fato: a guardada no aparelho sai junto, senão voltava ao
    // reabrir a parada.
    if (gravando) encerrarGravacao(false);
    aoFechar();
  }

  /**
   * Trocar de parada pelo mapa. Vale a mesma proteção do fechar: o rastro
   * gravado até aqui é do caminho DESTA parada e se perde na troca. O pai
   * remonta a tela (key por pedidoId), então todo o estado de chegada, pin e
   * recálculo zera junto — trocar sem isso mostraria o cartão de chegada da
   * parada anterior na parada nova.
   */
  function trocarPara(pedidoId: string) {
    if (!confirmarDescarteDaGravacao('Trocar de parada')) return;
    if (gravando) encerrarGravacao(false);
    aoTrocarParada(pedidoId);
  }

  function confirmarDescarteDaGravacao(acao: string): boolean {
    if (!gravando || pontosGravados === 0) return true;
    return window.confirm(`A gravação do caminho será descartada. ${acao} mesmo assim?`);
  }

  // A seta gira sempre pelo arco curto: interpolar 359°→1° pelo caminho
  // longo faria o ponteiro dar uma volta inteira a cada cruzamento do norte.
  const anguloSetaRef = useRef(0);
  const alvoSeta = rumoAoPin != null && rumoAparelho != null ? rumoAoPin - rumoAparelho : 0;
  anguloSetaRef.current += ((((alvoSeta - anguloSetaRef.current) % 360) + 540) % 360) - 180;

  /** ~2 km em linha reta: daqui "em instantes" descreve a realidade. */
  const RAIO_AVISO_CHEGADA_M = 2000;
  /**
   * Minutos que ainda dá para PROMETER ao cliente.
   *
   * `rerota.duracaoMin` é do ponto onde o recálculo foi pedido, e o recálculo só
   * acontece quando o motorista sai do traçado — pode ter sido 30 km atrás.
   * Rodando dentro do traçado, o que sobra é a duração menos o tempo decorrido.
   * Vencida a estimativa, devolve null: aí só resta "em instantes", e só se o
   * destino estiver de fato perto.
   */
  function minutosDoAviso(): number | null {
    if (rerota?.duracaoMin == null || !rerotaEmRef.current) return null;
    const restante = rerota.duracaoMin - (Date.now() - rerotaEmRef.current) / 60_000;
    return restante > 0 ? restante : null;
  }
  const podeAvisarChegada =
    minutosDoAviso() != null || (distanciaAoPin != null && distanciaAoPin <= RAIO_AVISO_CHEGADA_M);

  // Const local: o narrowing de `comprovanteDe` tem de sobreviver aos callbacks
  // do JSX — variável de state não é estreitável dentro de closure.
  const comprovanteAtual = comprovanteDe;

  const rotuloModo = chegou
    ? 'VOCÊ CHEGOU'
    : modoTrilha
      ? 'TRECHO APRENDIDO — SIGA A TRILHA'
      : trilha
        ? 'SIGA O TRAÇADO ATÉ A ENTRADA DA TRILHA'
        : 'SIGA O TRAÇADO';

  return (
    <div className="navegacao">
      <header className="nav-topo">
        <div>
          <div className="ordem">NAVEGANDO ATÉ</div>
          <h2>{parada.nome}</h2>
        </div>
        <button className="tema-botao" onClick={fechar} aria-label="Voltar à lista">
          ✕ FECHAR
        </button>
      </header>

      {gravando && (
        <div className="nav-gravando">
          ● GRAVANDO CAMINHO · {pontosGravados} {pontosGravados === 1 ? 'ponto' : 'pontos'}
        </div>
      )}

      {/* Mapa quebrado não pode impedir a entrega: o painel de baixo — endereço,
          referência, "como chegar" e o botão de confirmar — continua de pé. */}
      <LimiteDeErro oQue="O mapa da navegação">
        <MapaNavegacao
          key={estiloKey}
          estilo={estilo}
          pin={pinNoMapa}
          tracado={pontosTracado}
          trilha={trilha}
          modoTrilha={modoTrilha}
          posicao={leitura}
          rumo={rumoAparelho}
          ajustandoPin={ajustandoPin}
          aoAjustarPin={arrastarPin}
          outrasParadas={outrasParadas}
          aoTrocarParada={trocarPara}
        />
      </LimiteDeErro>
      {outrasParadas.length > 0 && (
        <div className="nav-dica-mapa">
          Toque no número de outra parada no mapa para navegar até ela.
        </div>
      )}

      <div className="nav-painel">
        {erroGps && !leitura && <div className="nav-gps-erro">⚠ {erroGps}</div>}

        {foraDoCaminho && (
          <div className="nav-desvio">
            <span>
              ⚠ Fora do traçado · {formatarDistancia(desvioM)}
              {erroRerota && ` — ${erroRerota}`}
            </span>
            {recalculando ? (
              <span className="nav-desvio-estado">recalculando…</span>
            ) : navigator.onLine ? (
              <button onClick={() => recalcularRef.current()}>Recalcular</button>
            ) : (
              <span className="nav-desvio-estado">sem sinal — traçado antigo</span>
            )}
          </div>
        )}
        {rerota && !foraDoCaminho && (
          <div className="nav-desvio ok">
            ✔ Traçado recalculado daqui · {rerota.distanciaKm} km até o destino
          </div>
        )}
        <div className="nav-direcao">
          <div
            className="nav-seta"
            style={{ transform: `rotate(${anguloSetaRef.current}deg)` }}
            aria-hidden
          >
            ➤
          </div>
          <div>
            <div className="nav-distancia">{formatarDistancia(distanciaAoPin)}</div>
            <div className="nav-modo">{rotuloModo}</div>
            {/* O carimbo que separa viagem de atendimento — mostrar dá ao
                motorista a certeza de que registrou sem ele fazer nada. */}
            {parada.chegouEm && (
              <div className="nav-chegada-carimbo">
                ✔ chegada registrada às{' '}
                {formatarHora(parada.chegouEm)}
              </div>
            )}
          </div>
        </div>

        {/* Aviso de APROXIMAÇÃO — e só de aproximação. Sem estimativa de
            estrada (o normal, quando não houve recálculo) o texto é "estou
            chegando em instantes", que a 20 km de distância é mentira. Então o
            botão só aparece quando há um minuto de verdade para dizer, ou
            quando o destino já está perto o bastante para "em instantes" ser
            honesto. Para o resto do dia existe o aviso com janela, na lista. */}
        {/* Só em celular: wa.me para fixo não chega, e o aviso ficava gravado. */}
        {!chegou && telefone && podeTerWhatsApp(telefone) && podeAvisarChegada && (
          <a
            className={`avisar${parada.avisadoEm ? ' feito' : ''}`}
            href={linkWhatsApp(
              telefone,
              mensagemDeChegada(minutosDoAviso(), parametrosAviso),
            )}
            target="_blank"
            rel="noreferrer"
            onClick={(evento) => {
              // O minuto é refeito NO TOQUE: a tela fica aberta rodando e o
              // href do render envelhece junto com a estimativa.
              evento.currentTarget.href = linkWhatsApp(
                telefone,
                mensagemDeChegada(minutosDoAviso(), parametrosAviso),
              );
              // E REGISTRA. Sem isto, o aviso mandado daqui — que é a tela onde
              // o motorista está justamente quando se aproxima — não deixava
              // rastro: a coluna "Avisados" do Admin Estoque e o par
              // avisados/não-avisados da produtividade perdiam o caminho mais
              // usado, e o laço que justifica o aviso não fechava.
              registrarAviso(rota, parada.pedidoId);
            }}
          >
            {parada.avisadoEm ? '✔ Cliente avisado' : '📣 Avisar que estou chegando'}
          </a>
        )}

        {!chegou && noPontoDoEndereco && (
          <p className="nav-instrucao">
            📍 Você está no ponto do ENDEREÇO do romaneio. Se a casa dela é aqui, toque CHEGUEI.
            Se o endereço está desatualizado, siga até a casa certa e toque CHEGUEI lá — ao
            confirmar a entrega, o app marca o local.
          </p>
        )}
        {!chegou && (
          <div className="nav-acoes">
            {!gravando && !precisaMapear && (
              <button className="insucesso-botao" onClick={iniciarGravacao}>
                ⏺ Gravar caminho
              </button>
            )}
            <button
              className="confirmar"
              onClick={() => {
                setChegou(true);
                // Sem o detector (local a confirmar), a chegada é este toque.
                if (precisaConfirmar && parada.status === 'em_rota' && !parada.chegouEm) {
                  registrarChegada(rota, parada.pedidoId);
                }
              }}
            >
              CHEGUEI
            </button>
          </div>
        )}

        {chegou && ajustandoPin && (
          <div className="nav-chegada">
            {pinAjustado ? (
              <>
                <p className="nav-instrucao">
                  Arraste o pin no mapa até o ponto exato da entrega, se precisar.
                  {/* A precisão do PIN, não a da leitura de agora: mostrar "±6 m"
                      de um pin que veio de uma leitura de ±2 km escondia o erro. */}
                  {precisaoDoPin !== null && ` (pin do GPS ±${Math.round(precisaoDoPin)} m)`}
                </p>
                {precisaoDoPin !== null && precisaoDoPin > PRECISAO_MAXIMA_CHEGADA_M && (
                  <p className="nav-instrucao">
                    ⚠ GPS ainda impreciso. Espere o sinal melhorar (o pin se ajusta sozinho) ou
                    arraste o pin até o portão antes de confirmar.
                  </p>
                )}
                <button className="confirmar" onClick={confirmarPinAqui}>
                  📍 Estou na porta dela — confirmar o pin (mesmo que ela não esteja)
                </button>
                {/* Na porta certa com a cliente ausente, o pin vale: é o
                    botão de cima. Este é só para quem não achou a casa. */}
                <button className="insucesso-botao" onClick={seguirSemPin}>
                  Não achei a casa — seguir sem marcar
                </button>
              </>
            ) : (
              // Sem leitura de GPS o pin no mapa ainda é o ponto aproximado do
              // geocodificador: gravá-lo como confirmado seria mentira que fica.
              <>
                <p className="nav-instrucao">
                  ⚠ Sem posição do GPS para marcar o pin. Arraste o pin no mapa até a porta do
                  cliente, ou siga sem marcar — o ponto continua aproximado e o app pede de novo
                  na próxima visita.
                </p>
                <button className="insucesso-botao" onClick={seguirSemPin}>
                  Seguir sem marcar o pin
                </button>
              </>
            )}
          </div>
        )}

        {chegou && perguntaReaprendizado && (
          <div className="nav-chegada">
            <p className="nav-instrucao">Caminho gravado. Tornar este o caminho padrão?</p>
            <div className="nav-acoes">
              <button className="confirmar" onClick={() => encerrarGravacao(true)}>
                ✔ Sim, usar este
              </button>
              <button className="insucesso-botao" onClick={() => encerrarGravacao(false)}>
                ✖ Descartar
              </button>
            </div>
          </div>
        )}

        {chegou && !ajustandoPin && !perguntaReaprendizado && (
          <div className="nav-chegada">
            {cliente && <DossieLocal cliente={cliente} />}
            {/* Com o comprovante aberto, os botões crus somem: dois caminhos de
                confirmar na mesma tela seria convite a pular o passo. */}
            {!comprovanteAtual && (
              <div className="nav-acoes">
                <button className="confirmar" onClick={() => setComprovanteDe('entregue')}>
                  ✔ Confirmar entrega
                </button>
                <button
                  className="insucesso-botao"
                  onClick={() => setInsucessoAberto(!insucessoAberto)}
                >
                  ✖ Registrar insucesso
                </button>
              </div>
            )}
            {!comprovanteAtual && insucessoAberto && (
              <div className="motivos">
                {MOTIVOS_INSUCESSO.map((m) => (
                  <button key={m.resultado} onClick={() => setComprovanteDe(m.resultado)}>
                    {m.rotulo}
                  </button>
                ))}
              </div>
            )}
            {comprovanteAtual && (
              <Comprovante
                resultado={comprovanteAtual}
                nomeCliente={parada.nome}
                // O local ainda a confirmar é marcado pela entrega, como na lista.
                localAConfirmar={precisaConfirmar && !seguiuSemMarcar}
                outrasNotas={outrasNotasDaCliente([...rota.paradas, ...(rota.excecoes ?? [])], parada.pedidoId).map(
                  (n) => n.numeroNota ?? n.pedidoId,
                )}
                aoConfirmar={({ recebidoPor, foto, marcarLocal, juntas }) =>
                  resolver(comprovanteAtual, { recebidoPor, foto, marcarLocal, juntas })
                }
                aoCancelar={() => {
                  aoCancelarConfirmacao?.(parada.pedidoId);
                  setComprovanteDe(null);
                }}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
