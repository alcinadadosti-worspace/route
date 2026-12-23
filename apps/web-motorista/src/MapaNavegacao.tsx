import { useEffect, useRef, useState } from 'react';
import {
  LngLatBounds,
  Map as MapaLibre,
  Marker,
  type GeoJSONSource,
  type LngLatLike,
  type StyleSpecification,
} from 'maplibre-gl';
import type { Feature, LineString } from 'geojson';
import 'maplibre-gl/dist/maplibre-gl.css';
import { decodificarPolyline, type GeoPonto, type Trilha } from '@rota/shared';
import { camadaContorno, camadaLinha, COR_ROTA, COR_TRILHA, larguraLinha } from './estiloRota';
import { cameraSeguindo, rumoValido } from './cameraNavegacao';

/** Seta de navegação apontando para o norte; o marcador gira com o rumo. */
const SETA_SVG =
  '<svg viewBox="0 0 40 40" width="52" height="52" aria-hidden="true">' +
  '<path d="M20 3 L35 35 L20 27 L5 35 Z" fill="#1d6ef2" stroke="#fff" stroke-width="3" stroke-linejoin="round"/>' +
  '</svg>';

/**
 * Mapa da navegação por parada (RF-17, seção 11.3). Ao contrário do mapa de
 * visão geral, este é criado UMA vez e atualizado por referência: a posição
 * chega a cada segundo e recriar o MapLibre a cada leitura é inviável.
 * Camadas: traçado planejado (contexto), trilha aprendida (destaca no
 * handoff), pin do destino (arrastável no ajuste) e posição do veículo.
 */
/** Parada que não é o destino atual, mostrada no mapa para troca em um toque. */
export interface OutraParada {
  pedidoId: string;
  ordem: number;
  nome: string;
  coordenada: GeoPonto;
}

export function MapaNavegacao({
  pin,
  tracado,
  trilha,
  modoTrilha,
  posicao,
  rumo,
  ajustandoPin,
  aoAjustarPin,
  estilo,
  outrasParadas,
  aoTrocarParada,
}: {
  pin: GeoPonto;
  /**
   * Caminho a desenhar, já decodificado e já RECORTADO no trecho desta parada
   * (ou o traçado recalculado, quando houve re-rota). Recebe pontos e não a
   * polyline da rota inteira de propósito: desenhar o dia todo aqui não aponta
   * para o destino, que é a única pergunta desta tela.
   */
  tracado: GeoPonto[];
  trilha: Trilha | null;
  modoTrilha: boolean;
  posicao: GeoPonto | null;
  /** Para onde o aparelho aponta (bússola → rumo do GPS → deslocamento), em graus. */
  rumo: number | null;
  /** Pin arrastável (RF-07) — a câmera para de seguir o veículo. */
  ajustandoPin: boolean;
  aoAjustarPin: (p: GeoPonto) => void;
  /** Demais paradas por entregar — tocar em uma troca o destino da navegação. */
  outrasParadas: OutraParada[];
  aoTrocarParada: (pedidoId: string) => void;
  /** Capturado na montagem. Se o estilo mudar (instalação do mapa offline no
   * meio da navegação), o pai remonta este componente via `key`, então não é
   * preciso reagir à prop aqui. */
  estilo: StyleSpecification;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapaRef = useRef<MapaLibre | null>(null);
  const marcadorPinRef = useRef<Marker | null>(null);
  const marcadorPosicaoRef = useRef<Marker | null>(null);
  const veiculoNoMapaRef = useRef(false);
  /** Gesto do motorista pausa o follow — a câmera não pode brigar com o dedo. */
  const seguirAPartirDeRef = useRef(0);
  const [pronto, setPronto] = useState(false);
  /** Seguindo (inclinado, girado para a frente) ou vendo você + o destino. */
  const [visao, setVisao] = useState<'seguir' | 'geral'>('seguir');
  /** Último rumo válido: parado, o GPS não dá rumo e a seta não pode girar à toa. */
  const ultimoRumoRef = useRef<number | null>(null);
  const elementoVeiculoRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!containerRef.current) return;
    const mapa = new MapaLibre({
      container: containerRef.current,
      style: estilo,
      center: [pin.lng, pin.lat] as LngLatLike,
      zoom: 14,
    });
    mapaRef.current = mapa;
    // Mapa em branco na navegação é cego sem isto: em campo o console é o
    // único diagnóstico (tile do PMTiles, glyph, sprite que falhou).
    mapa.on('error', (evento) => console.error('[mapa-navegacao]', evento.error));

    mapa.on('load', () => {
      // Ordem importa: contorno embaixo, cor em cima; e a trilha depois da
      // rota, porque no trecho final ela é que manda.
      mapa.addSource('planejada', { type: 'geojson', data: linhaVazia() });
      mapa.addLayer(camadaContorno('planejada-contorno', 'planejada', 6));
      mapa.addLayer(camadaLinha('planejada', 'planejada', 6, COR_ROTA));
      mapa.addSource('trilha', { type: 'geojson', data: linhaVazia() });
      mapa.addLayer(camadaContorno('trilha-contorno', 'trilha', 5));
      mapa.addLayer(camadaLinha('trilha', 'trilha', 5, COR_TRILHA, [1, 2]));
      setPronto(true);
    });

    const marcadorPin = new Marker({ color: '#ff5f1f' })
      .setLngLat([pin.lng, pin.lat])
      .addTo(mapa);
    marcadorPin.on('dragend', () => {
      const posicaoPin = marcadorPin.getLngLat();
      aoAjustarPin({ lat: posicaoPin.lat, lng: posicaoPin.lng });
    });
    marcadorPinRef.current = marcadorPin;

    const elementoVeiculo = document.createElement('div');
    elementoVeiculo.className = 'veiculo-marcador';
    elementoVeiculo.innerHTML = SETA_SVG;
    elementoVeiculoRef.current = elementoVeiculo;
    // Giro no plano do MAPA: com a câmera girada, a seta continua apontando
    // para a rua em que o caminhão está. De pé para a TELA: deitada junto com
    // a inclinação ela ficava um traço achatado, difícil de achar de relance.
    marcadorPosicaoRef.current = new Marker({
      element: elementoVeiculo,
      rotationAlignment: 'map',
      pitchAlignment: 'viewport',
    });

    // `originalEvent` distingue gesto do usuário de movimento do easeTo.
    const aoInteragir = (evento: { originalEvent?: unknown }) => {
      if (evento.originalEvent) seguirAPartirDeRef.current = Date.now() + 10_000;
    };
    mapa.on('dragstart', aoInteragir);
    mapa.on('zoomstart', aoInteragir);

    if (import.meta.env.DEV) {
      (window as unknown as { __mapaNavegacao?: unknown }).__mapaNavegacao = mapa;
    }

    return () => {
      mapaRef.current = null;
      veiculoNoMapaRef.current = false;
      setPronto(false);
      mapa.remove();
    };
    // Criação única: as props mudam via efeitos abaixo, sem recriar o mapa.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Demais paradas por entregar: um toque troca o destino sem voltar à lista.
  // O callback vai por referência — recriar os marcadores a cada render do pai
  // faria o marcador sumir debaixo do dedo no meio do toque.
  const aoTrocarRef = useRef(aoTrocarParada);
  aoTrocarRef.current = aoTrocarParada;
  const chaveOutras = outrasParadas.map((p) => p.pedidoId).join('|');
  useEffect(() => {
    const mapa = mapaRef.current;
    if (!mapa) return;
    const marcadores = outrasParadas.map((p) => {
      const elemento = document.createElement('button');
      elemento.type = 'button';
      elemento.className = 'marcador-outra-parada';
      elemento.textContent = String(p.ordem).padStart(2, '0');
      elemento.title = `Navegar até ${p.nome}`;
      elemento.setAttribute('aria-label', `Navegar até a parada ${p.ordem}, ${p.nome}`);
      elemento.addEventListener('click', (evento) => {
        // Sem isto o clique também vira gesto de mapa e pausa o follow da câmera.
        evento.stopPropagation();
        aoTrocarRef.current(p.pedidoId);
      });
      return new Marker({ element: elemento })
        .setLngLat([p.coordenada.lng, p.coordenada.lat])
        .addTo(mapa);
    });
    return () => marcadores.forEach((m) => m.remove());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chaveOutras]);

  // Caminho até esta parada e trilha aprendida.
  useEffect(() => {
    const mapa = mapaRef.current;
    if (!mapa || !pronto) return;
    atualizarLinha(mapa, 'planejada', tracado);
    atualizarLinha(mapa, 'trilha', trilha ? decodificarPolyline(trilha.polyline) : []);
  }, [pronto, tracado, trilha]);

  // Handoff (seção 11.3): a trilha tracejada vira linha cheia e mais grossa —
  // o contorno cresce junto, senão a linha engorda e o realce some.
  useEffect(() => {
    const mapa = mapaRef.current;
    if (!mapa || !pronto) return;
    const base = modoTrilha ? 7 : 5;
    mapa.setPaintProperty('trilha', 'line-dasharray', modoTrilha ? [1, 0] : [1, 2]);
    mapa.setPaintProperty('trilha', 'line-width', larguraLinha(base));
    mapa.setPaintProperty('trilha-contorno', 'line-width', larguraLinha(base + 3));
  }, [pronto, modoTrilha]);

  // Pin do destino: segue o doc do cliente; arrastável só durante o ajuste.
  useEffect(() => {
    marcadorPinRef.current?.setLngLat([pin.lng, pin.lat]);
  }, [pin.lat, pin.lng]);
  useEffect(() => {
    marcadorPinRef.current?.setDraggable(ajustandoPin);
    if (ajustandoPin && mapaRef.current) {
      // Arrastar o pin num mapa inclinado e girado erra o lugar: o ajuste é
      // de cima, com o norte para cima.
      mapaRef.current.easeTo({
        center: [pin.lng, pin.lat],
        zoom: 17,
        bearing: 0,
        pitch: 0,
        padding: { top: 0, bottom: 0, left: 0, right: 0 },
        duration: 600,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ajustandoPin]);

  // Posição do veículo: marcador + câmera. Indo até o destino, enquadra VOCÊ +
  // o PIN juntos (você sempre vê para onde ir); no modo trilha (já coladinho no
  // ponto de entrada), passa a seguir só o veículo, de perto.
  useEffect(() => {
    const mapa = mapaRef.current;
    if (!mapa || !posicao) return;
    const marcador = marcadorPosicaoRef.current!;
    marcador.setLngLat([posicao.lng, posicao.lat]);
    if (!veiculoNoMapaRef.current) {
      marcador.addTo(mapa);
      veiculoNoMapaRef.current = true;
    }
    if (!ajustandoPin && Date.now() >= seguirAPartirDeRef.current) {
      if (visao === 'seguir') {
        mapa.easeTo({
          ...cameraSeguindo({
            posicao,
            rumo: ultimoRumoRef.current,
            giroAtual: mapa.getBearing(),
            modoTrilha,
            alturaDaTelaPx: containerRef.current?.clientHeight ?? 0,
          }),
          duration: 800,
        });
      } else {
        const limites = new LngLatBounds([posicao.lng, posicao.lat], [posicao.lng, posicao.lat]);
        limites.extend([pin.lng, pin.lat]);
        // O padding do "seguir" fica gravado no mapa: sem zerar, o
        // enquadramento saía empurrado para baixo.
        mapa.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
        mapa.fitBounds(limites, { padding: 90, maxZoom: 16, bearing: 0, pitch: 0, duration: 800 });
      }
    }
  }, [posicao, ajustandoPin, modoTrilha, pin.lat, pin.lng, visao]);

  // A seta gira com o rumo; sem rumo conhecido ainda, é a bolinha de antes
  // (uma seta apontando para o norte por padrão mentiria a direção).
  useEffect(() => {
    const valido = rumoValido(rumo);
    if (valido !== null) ultimoRumoRef.current = valido;
    const conhecido = ultimoRumoRef.current;
    elementoVeiculoRef.current?.classList.toggle('com-rumo', conhecido !== null);
    if (conhecido !== null) marcadorPosicaoRef.current?.setRotation(conhecido);
  }, [rumo]);

  return (
    <div className="mapa-navegacao-moldura">
      <div ref={containerRef} className="mapa mapa-navegacao" />
      <button
        type="button"
        className="botao-visao alvo-toque"
        onClick={() => {
          // Trocar de visão é pedido explícito: a câmera volta a obedecer já,
          // mesmo dentro da pausa de 10 s de um gesto anterior.
          seguirAPartirDeRef.current = 0;
          setVisao((v) => (v === 'seguir' ? 'geral' : 'seguir'));
        }}
      >
        {visao === 'seguir' ? '🗺 Ver destino' : '🧭 Seguir'}
      </button>
    </div>
  );
}

function linhaVazia(): Feature<LineString> {
  return { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [] } };
}

function atualizarLinha(mapa: MapaLibre, id: string, pontos: GeoPonto[]): void {
  const fonte = mapa.getSource(id) as GeoJSONSource | undefined;
  fonte?.setData({
    type: 'Feature',
    properties: {},
    geometry: { type: 'LineString', coordinates: pontos.map((p) => [p.lng, p.lat]) },
  });
}
