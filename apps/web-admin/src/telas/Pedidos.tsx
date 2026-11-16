import { Fragment, useEffect, useState } from 'react';
import { formatarCarga, formatarDia, quantidadeDeItens, type Cliente, type Pedido } from '@rota/shared';
import { apagarPedido, listarClientes, listarPedidos } from '../api';
import { FotoReferencia } from '../FotoReferencia';
import { CampoBusca } from '../CampoBusca';
import { casaBusca } from '../buscaPedido';

/**
 * Só o que ainda não foi executado em campo pode ser apagado (a API confere
 * também). Pedido `em_rota` PODE: a parada sai da rota junto.
 */
const APAGAVEIS = new Set([
  'importado',
  'pendente_de_mapeamento',
  'pendente_de_decisao',
  'pronto_para_rota',
  'retirada',
  'entregue_no_erp',
  'em_rota',
]);

export const ROTULO_STATUS: Record<string, { texto: string; classe: string }> = {
  pendente_de_mapeamento: { texto: 'Pendente de mapeamento', classe: 'pendente' },
  pendente_de_decisao: { texto: 'Aguardando decisão', classe: 'pendente' },
  pronto_para_rota: { texto: 'Pronto para rota', classe: 'pronto' },
  retirada: { texto: 'Retirada no balcão', classe: '' },
  // O ERP afirma, não confirmado aqui: libera-se na aba Rotas (Fora da montagem).
  entregue_no_erp: { texto: 'Entregue no ERP (fora da rota)', classe: '' },
  importado: { texto: 'Importado', classe: '' },
  em_rota: { texto: 'Em rota', classe: '' },
  entregue: { texto: 'Entregue', classe: 'pronto' },
  insucesso: { texto: 'Insucesso', classe: '' },
};

export function Pedidos() {
  const [pedidos, setPedidos] = useState<Array<{ id: string } & Pedido>>([]);
  const [clientes, setClientes] = useState<Record<string, Cliente>>({});
  const [filtro, setFiltro] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(true);

  useEffect(() => {
    // O dossiê do local mora no CLIENTE, não no pedido — é o que faz foto e
    // observação valerem para todo pedido futuro do mesmo endereço. Para
    // MOSTRAR isso ao lado do pedido, é preciso trazer os clientes junto.
    Promise.all([listarPedidos(), listarClientes()])
      .then(([ps, cs]) => {
        setPedidos(ps);
        setClientes(Object.fromEntries(cs.map((c) => [c.id, c])));
      })
      .catch((e) => setErro(e instanceof Error ? e.message : 'Falha ao listar'))
      .finally(() => setCarregando(false));
  }, []);

  /** Pedido sendo apagado: o ✕ dele gira até o servidor responder. */
  const [apagando, setApagando] = useState<string | null>(null);

  async function apagar(p: { id: string } & Pedido) {
    // Some da tela para sempre: vale um passo de confirmação com o número da
    // nota, para não apagar a linha de baixo por engano. Em rota, o aviso diz
    // que a parada sai do celular do motorista — é a consequência que importa.
    const aviso =
      p.status === 'em_rota'
        ? // O aviso da volta também aqui: só o caso fora de rota o tinha, e a
          // nota tirada da rota voltava pronta na planilha seguinte.
          `Apagar a nota ${p.numeroNota}/${p.serie}?\n\nEla está numa rota publicada: a parada sai da rota e desaparece do app do motorista. Se o PDF da rota já foi impresso, avise o motorista para NÃO entregar — a folha dele ainda tem a parada.\n\nSe ela vier de novo numa planilha importada (as do ERP se repetem), ela volta.`
        : `Apagar a nota ${p.numeroNota}/${p.serie}? A importação dela é desfeita — mas, se ela vier de novo numa planilha importada (as do ERP se repetem), ela volta.`;
    if (!window.confirm(aviso)) return;
    setErro(null);
    setApagando(p.id);
    try {
      const { rotaApagada } = await apagarPedido(p.id);
      setPedidos((atual) => atual.filter((outro) => outro.id !== p.id));
      if (rotaApagada) setAviso(`Era a última parada: a rota ${rotaApagada} também foi apagada.`);
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao apagar');
    } finally {
      setApagando(null);
    }
  }

  // A busca das outras listas (aceita a nota como a coluna mostra, "302856/1",
  // e o pedido colado com pontos) — mais o lote, que só esta aba mostra.
  const q = filtro.trim();
  const filtrados = q
    ? pedidos.filter(
        (p) => casaBusca(p, clientes[p.clienteId]?.nome ?? '', q) || (p.lote ?? '').includes(q),
      )
    : pedidos;

  return (
    <section className="cartao">
      <h2>Pedidos</h2>
      {pedidos.length > 0 && (
        <CampoBusca
          valor={filtro}
          aoMudar={setFiltro}
          rotulo="Filtrar pedidos"
          placeholder="Nº da nota, pedido, lote, romaneio ou cliente…"
        />
      )}
      {erro && <div className="erro">{erro}</div>}
      {aviso && <div className="alerta">{aviso}</div>}
      {carregando && <div className="vazio">Carregando os pedidos…</div>}
      {!carregando && !erro && pedidos.length === 0 && (
        <div className="vazio">Nenhum pedido importado ainda. Comece pela aba Importação.</div>
      )}
      {pedidos.length > 0 && filtrados.length === 0 && (
        <div className="vazio">Nenhum pedido bate com “{filtro}”.</div>
      )}
      {filtrados.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>Nota</th>
              <th>Cliente</th>
              <th>Pedido / Lote</th>
              <th>Emitida em</th>
              <th>Itens</th>
              <th>Vol · Peso</th>
              <th>Valor</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {filtrados.map((p) => {
              const s = ROTULO_STATUS[p.status] ?? { texto: p.status, classe: '' };
              const c = clientes[p.clienteId];
              const temDossie = Boolean(c?.fotoReferenciaPath || c?.observacoes);
              return (
                <Fragment key={p.id}>
                <tr>
                  <td className="mono">
                    {p.numeroNota}/{p.serie}
                  </td>
                  <td>
                    {c?.nome ?? '—'}
                    <div className="sub">
                      {c ? `${c.enderecoFiscal.bairro}, ${c.enderecoFiscal.municipio}` : ''}
                    </div>
                  </td>
                  <td className="mono">
                    {p.numeroPedido ?? '—'} ·{' '}
                    {p.romaneio ? `romaneio ${p.romaneio}` : p.digitado ? 'digitado' : (p.lote ?? '—')}
                  </td>
                  {/* Dia como se lê aqui, 28/10/2026 — saía "2026-10-28". O emitidoEm já
                      vem com o fuso de Maceió (-03:00): os 10 primeiros caracteres são o dia local. */}
                  <td>{formatarDia(p.emitidoEm?.slice(0, 10), true)}</td>
                  {/* O romaneio não traz itens nem valor: "0" e "R$ 0,00" pareceriam
                      pedido vazio. */}
                  <td>{p.romaneio || p.digitado ? '—' : quantidadeDeItens(p)}</td>
                  <td>
                    {formatarCarga(p.volumes, p.pesoBrutoKg)}
                  </td>
                  <td className="mono">
                    {p.romaneio || p.digitado
                      ? '—'
                      : p.valorTotal.toLocaleString('pt-BR', {
                          style: 'currency',
                          currency: 'BRL',
                        })}
                  </td>
                  <td>
                    <span className={`chip ${s.classe}`}>{s.texto}</span>
                  </td>
                  <td>
                    {APAGAVEIS.has(p.status) && (
                      <button
                        className="apagar"
                        title={`Apagar a nota ${p.numeroNota}`}
                        aria-label={`Apagar a nota ${p.numeroNota}`}
                        disabled={apagando !== null}
                        onClick={() => void apagar(p)}
                      >
                        {apagando === p.id ? <span className="giro pequeno so-giro" aria-hidden="true" /> : '✕'}
                      </button>
                    )}
                  </td>
                </tr>
                {/* O dossiê do local, do doc do CLIENTE. Aparece em TODO pedido
                    dele, inclusive nos futuros — é esse o ponto: o que o
                    motorista aprendeu numa entrega serve para a próxima. */}
                {temDossie && (
                  <tr className="dossie-linha">
                    <td />
                    <td colSpan={8}>
                      <div className="dossie-bloco">
                        {c!.fotoReferenciaPath && (
                          <FotoReferencia
                            caminho={c!.fotoReferenciaPath}
                            alt={`Referência do local de ${c!.nome}`}
                          />
                        )}
                        {c!.observacoes && <div className="dossie-obs-admin">📌 {c!.observacoes}</div>}
                      </div>
                    </td>
                  </tr>
                )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
