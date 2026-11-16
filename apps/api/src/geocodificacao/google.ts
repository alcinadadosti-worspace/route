import { chaveDeMunicipio, type EnderecoFiscal, type GeoPonto } from '@rota/shared';

/**
 * Geocodificação automática (seção 9, passo 3) — Google Geocoding API.
 * Só é consultada para endereço urbano plausível de cliente ainda sem
 * coordenada; com o cache permanente por cliente (a coordenada fica no
 * cadastro), cada endereço é geocodificado no máximo uma vez na vida.
 */

export interface ResultadoGeocodificacao {
  coordenada: GeoPonto;
  /** true = precisão de endereço/rua dentro do município esperado. */
  precisa: boolean;
  /** true = o resultado caiu no município esperado, mesmo que aproximado (nível
   * cidade). Um ponto aproximado no município certo serve de partida para o
   * motorista mapear; fora do município é ponto errado e deve ser descartado. */
  municipioConfere: boolean;
}

export interface Geocodificador {
  /**
   * `null` = DEFINITIVO: o endereço não existe no mapa (vale guardar, para não
   * pagar a mesma busca de novo). Exceção = PASSAGEIRO: a Google não respondeu
   * agora (rede, 5xx, cota, chave) — nada se guarda, tenta-se depois.
   */
  geocodificar(endereco: EnderecoFiscal): Promise<ResultadoGeocodificacao | null>;
}

/**
 * A Google não respondeu AGORA — o que é diferente de "esse endereço não existe
 * no mapa". Antes as duas coisas eram `null`, e um timeout ou a cota estourada
 * viravam a marca permanente de "a busca não achou": depois que a Google
 * voltava, nenhum clique em "Localizar" buscava mais aquele endereço.
 *
 * `pararLote`: a recusa vale para TODA chamada seguinte (cota, chave recusada),
 * e seguir batendo no resto do lote só repete o erro.
 */
export class FalhaDeGeocodificacao extends Error {
  constructor(
    motivo: string,
    readonly pararLote: boolean,
  ) {
    super(`A Google não respondeu a busca de endereço (${motivo})`);
    this.name = 'FalhaDeGeocodificacao';
  }
}

/** Status da Geocoding API que recusam qualquer busca até a situação mudar. */
const RECUSAS = new Set(['OVER_QUERY_LIMIT', 'OVER_DAILY_LIMIT', 'REQUEST_DENIED']);

const ENDPOINT = 'https://maps.googleapis.com/maps/api/geocode/json';

export function criarGeocodificadorGoogle(
  chave: string | undefined = process.env.GOOGLE_MAPS_API_KEY,
): Geocodificador | null {
  if (!chave) return null;

  return {
    async geocodificar(endereco: EnderecoFiscal): Promise<ResultadoGeocodificacao | null> {
      const texto = [
        `${endereco.logradouro}, ${endereco.numero}`,
        endereco.bairro,
        `${endereco.municipio} - ${endereco.uf}`,
        formatarCep(endereco.cep),
        'Brasil',
      ]
        .filter(Boolean)
        .join(', ');

      const parametros = new URLSearchParams({ address: texto, region: 'br', key: chave });
      const resposta = await fetch(`${ENDPOINT}?${parametros.toString()}`);
      if (!resposta.ok) {
        throw new FalhaDeGeocodificacao(`HTTP ${resposta.status}`, resposta.status === 403 || resposta.status === 429);
      }

      const corpo: any = await resposta.json();
      const status = String(corpo?.status ?? '');
      // Definitivos: ZERO_RESULTS é o endereço que não existe no mapa;
      // INVALID_REQUEST é a busca sem endereço (campos vazios) — repetir a
      // mesma busca dá o mesmo resultado.
      if (status === 'ZERO_RESULTS' || status === 'INVALID_REQUEST') return null;
      if (status !== 'OK') throw new FalhaDeGeocodificacao(status || 'resposta sem status', RECUSAS.has(status));
      const resultado = corpo?.results?.[0];
      if (!resultado) return null;

      const local = resultado.geometry?.location;
      if (typeof local?.lat !== 'number' || typeof local?.lng !== 'number') return null;

      // Precisão "endereço/rua": tudo que não for centroide aproximado (nível cidade).
      const tipoPrecisao = String(resultado.geometry?.location_type ?? 'APPROXIMATE');
      const nivelEndereco = tipoPrecisao !== 'APPROXIMATE';

      // Dentro do município esperado? (resultado fora do município é ponto errado
      // com cara de certo — vira pendente de mapeamento.)
      // Chave sem pontuação: o Google escreve "Olho d'Água Grande" e a planilha
      // "OLHO DÁGUA GRANDE" — comparar só sem acento descartava o ponto certo
      // como cidade errada, e o pedido ficava sem ponto para sempre.
      const municipioEsperado = chaveDeMunicipio(endereco.municipio);
      const componentes: any[] = resultado.address_components ?? [];
      const municipioBate = componentes.some(
        (c) =>
          (c.types?.includes('administrative_area_level_2') || c.types?.includes('locality')) &&
          chaveDeMunicipio(String(c.long_name ?? '')) === municipioEsperado,
      );

      return {
        coordenada: { lat: local.lat, lng: local.lng },
        precisa: nivelEndereco && municipioBate,
        municipioConfere: municipioBate,
      };
    },
  };
}

function formatarCep(cep: string): string {
  const digitos = cep.replace(/\D/g, '');
  return digitos.length === 8 ? `${digitos.slice(0, 5)}-${digitos.slice(5)}` : cep;
}
