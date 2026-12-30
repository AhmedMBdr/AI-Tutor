import type { WhiteboardAction } from "../types/dsl";
import type { LoadedFigurePayload } from "../whiteboard/scene/types";

export const SANDBOX_TCP_SEQUENCE = `sequenceDiagram
    Client->>Server: SYN
    Server-->>Client: SYN-ACK
    Client->>Server: ACK`;

export const SANDBOX_PROCESS_STATE = `stateDiagram-v2
    [*] --> New
    New --> Ready
    Ready --> Running
    Running --> Waiting
    Waiting --> Ready
    Running --> Terminated
    Terminated --> [*]`;

const SAMPLE_CPU_SVG =
  "data:image/svg+xml;base64," +
  btoa(
    `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="240" viewBox="0 0 480 240">` +
      `<rect x="4" y="4" width="472" height="232" rx="12" fill="#EDEAFB" stroke="#0C3F83" stroke-width="3"/>` +
      `<rect x="28" y="64" width="120" height="112" rx="8" fill="#D6E4F3" stroke="#0C3F83" stroke-width="2"/>` +
      `<text x="88" y="126" text-anchor="middle" font-family="sans-serif" font-size="18" fill="#050B1C">Registers</text>` +
      `<rect x="192" y="64" width="120" height="112" rx="8" fill="#BFE7FE" stroke="#0074BF" stroke-width="2"/>` +
      `<text x="252" y="126" text-anchor="middle" font-family="sans-serif" font-size="18" fill="#050B1C">ALU</text>` +
      `<rect x="348" y="64" width="104" height="112" rx="8" fill="#D6E4F3" stroke="#0C3F83" stroke-width="2"/>` +
      `<text x="400" y="126" text-anchor="middle" font-family="sans-serif" font-size="18" fill="#050B1C">Cache</text>` +
      `</svg>`,
  );

export async function loadSandboxFigure(
  figureId: string,
): Promise<LoadedFigurePayload | null> {
  if (figureId !== "sandbox_cpu_datapath") {
    return null;
  }
  return {
    fileId: "sandbox_fig_cpu",
    mime: "image/svg+xml",
    dataUrl: SAMPLE_CPU_SVG,
    assetUrl: "/api/prep/lectures/sandbox/assets/cpu_datapath.svg",
    naturalWidth: 480,
    naturalHeight: 240,
    created: Date.now(),
  };
}

export function buildTcpSequenceActions(seq: number): WhiteboardAction[] {
  return [
    {
      type: "render_mermaid",
      id: `tcp_seq_${seq}`,
      code: SANDBOX_TCP_SEQUENCE,
      label: "TCP 3-Way Handshake",
      zone: "left",
    },
  ];
}

export function buildProcessStateActions(seq: number): WhiteboardAction[] {
  return [
    {
      type: "render_mermaid",
      id: `proc_state_${seq}`,
      code: SANDBOX_PROCESS_STATE,
      label: "Process Lifecycle",
      zone: "right",
    },
  ];
}

export function buildFigureDemoActions(seq: number): WhiteboardAction[] {
  const id = `cpu_fig_${seq}`;
  return [
    {
      type: "show_figure",
      id,
      figure_id: "sandbox_cpu_datapath",
      label: "CPU Datapath",
      zone: "center",
    },
    { type: "highlight", ids: [id], style: "focus" },
    { type: "annotate", target_id: id, text: "ALU executes arithmetic ops" },
  ];
}
