import { useMemo, useState } from 'react';
import { clientesComEnderecoDesatualizado, progressoDoMapeamento, type Cliente } from '@rota/shared';
import { dispensarEnderecoDesatualizado } from './api';
import { diaDoInstante, numeroPtBr } from './formatos';

/**
 * O que os motoristas já ensinaram ao app sobre onde as clientes moram.
 *
 * Dois blocos: quanto da base ENTREGUE tem local confirmado em campo (por
 * cidade, a que mais falta primeiro) — é o número que diz quando a rota
 * automatizada passa a valer a pena —, e os endereços que o motorista
 * descobriu desatualizados: o local confirmado caiu longe do ponto da rua do
 * romaneio. Esse segundo é lista de trabalho do escritório: corrigir no ERP.
 */
export function LocaisEmCampo({
  clientes,
  aoAtualizar,
}: {
  clientes: Array<{ id: string } & Cliente>;
  aoAtualizar: (id: string, campos: Partial<Cliente>) => void;
}) {
  const progresso = useMemo(() => progressoDoMapeamento(clientes), [clientes]);
  const desatualizados = useMemo(() => clientesComEnderecoDesatualizado(clientes), [clientes]);
  const [dispensando, setDispensando] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [abertoProgresso, setAbertoProgresso] = useState(false);

  if (progresso.total === 0 && desatualizados.length === 0) return null;
  const pct = progresso.total > 0 ? Math.round((progresso.confirmados / progresso.total) * 100) : 0;

  async function dispensar(id: string, nome: string) {
    if (
      !window.confirm(
        `Tirar ${nome} da lista?\n\n` +
          'Faça isso depois de corrigir o endereço no ERP (ou se o ponto da busca é que estava ' +
          'errado). O local que o motorista confirmou continua valendo.',
      )
    ) {
      return;
    }
    setErro(null);
    setDispensando(id);
    try {
      await dispensarEnderecoDesatualizado(id);
      aoAtualizar(id, { pontoDoEndereco: null });
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao tirar da lista');
    } finally {
      setDispensando(null);
    }
  }

  return (
    <div className="locais-campo">
      {progresso.total > 0 && (
        <div className="locais-resumo">
          <div>
            <strong>Locais confirmados em campo:</strong> {numeroPtBr(progresso.confirmados)} de {numeroPtBr(progresso.total)}{' '}
            clientes que já estiveram em rota ({pct}%).
            <div className="locais-barra" aria-hidden="true">
              <span style={{ width: `${pct}%` }} />
            </div>
            <div className="locais-nota">
              O resto ainda está no ponto do endereço do romaneio. A rota automatizada passa a valer a
              pena perto de 80%; até lá, o motorista roda pela rota própria e cada entrega confirma um
              local.
            </div>
          </div>
          <button className="ligacao alvo-toque" onClick={() => setAbertoProgresso((a) => !a)}>
            {abertoProgresso ? 'Fechar cidades' : 'Ver por cidade'}
          </button>
        </div>
      )}
      {abertoProgresso && (
        <table className="locais-cidades">
          <thead>
            <tr>
              <th>Cidade</th>
              <th>Confirmados</th>
              <th>Faltam</th>
            </tr>
          </thead>
          <tbody>
            {progresso.cidades.map((c) => (
              <tr key={c.cidade}>
                <td>{c.cidade}</td>
                <td className="mono">
                  {c.confirmados} de {c.total}
                </td>
                <td className="mono">{c.total - c.confirmados}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {desatualizados.length > 0 && (
        <div className="alerta">
          <strong>
            {desatualizados.length} endereço(s) desatualizado(s), descoberto(s) em campo.
          </strong>{' '}
          O motorista entregou longe do ponto da rua que o romaneio traz — a cliente mora em outro
          lugar. Corrija o endereço no ERP; o app já usa o local certo nas próximas rotas.
          {erro && <div className="erro">{erro}</div>}
          <table className="locais-desatualizados">
            <thead>
              <tr>
                <th>Cliente</th>
                <th>Endereço do romaneio</th>
                <th>Distância</th>
                <th>Confirmado em</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {desatualizados.map((c) => {
                const e = c.enderecoFiscal;
                return (
                  <tr key={c.id}>
                    <td>{c.nome}</td>
                    <td>
                      {e.logradouro}, {e.numero} — {e.bairro}, {e.municipio}/{e.uf}
                    </td>
                    <td className="mono">{numeroPtBr(c.distanciaM / 1000)} km</td>
                    {/* Dia em Alagoas: o mapeadoEm é gravado em UTC. */}
                    <td className="mono">{diaDoInstante(c.mapeadoEm, true)}</td>
                    <td>
                      {/* O local CERTO no mapa — é o que o escritório precisa para
                          escrever o endereço novo no ERP. */}
                      {c.coordenada && (
                        <a
                          className="ligacao alvo-toque"
                          href={`https://www.google.com/maps/search/?api=1&query=${c.coordenada.lat},${c.coordenada.lng}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          ver local
                        </a>
                      )}{' '}
                      <button
                        className="ligacao alvo-toque"
                        disabled={dispensando !== null}
                        onClick={() => void dispensar(c.id, c.nome)}
                      >
                        {dispensando === c.id ? '…' : 'Já corrigi'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
