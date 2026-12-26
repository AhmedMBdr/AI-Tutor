import type { TutorTurn } from "../types/dsl";

export type MockLessonId = "os_paging" | "avl_rl_rotation" | "risc_pipeline";

export interface MockLessonSpec {
  id: MockLessonId;
  title: string;
  filename: string;
  turn: TutorTurn;
}

export const MOCK_LESSONS: Record<MockLessonId, MockLessonSpec> = {
  os_paging: {
    id: "os_paging",
    title: "OS Paging",
    filename: "os_paging.excalidraw",
    turn: {
      topic: "OS Virtual Memory Paging",
      beats: [
        {
          beat_id: "paging_b1",
          speech_text: "The CPU generates a Virtual Address split into VPN and Offset.",
          actions: [
            {
              type: "add_node",
              id: "title_paging",
              kind: "ellipse",
              label: "Virtual -> Physical Address Translation",
              zone: "header",
            },
            {
              type: "add_node",
              id: "node_va",
              kind: "box",
              label: "Virtual Address\nVPN = 1 | Offset = 0x04",
              zone: "left",
            },
            {
              type: "add_node",
              id: "check_tlb",
              kind: "diamond",
              label: "TLB Hit?",
              zone: "left",
            },
            {
              type: "connect",
              from_id: "node_va",
              to_id: "check_tlb",
              label: "lookup",
            },
          ],
        },
        {
          beat_id: "paging_b2",
          speech_text: "On a TLB miss, the MMU indexes the Page Table by VPN to find Frame 9.",
          actions: [
            {
              type: "add_table",
              id: "pt",
              headers: ["VPN", "Frame", "Valid"],
              rows: [
                ["0", "5", "1"],
                ["1", "9", "1"],
                ["2", "-", "0"],
              ],
              highlight_cells: [[1, 1]],
            },
            {
              type: "connect",
              from_id: "check_tlb",
              to_id: "pt",
              label: "miss -> walk",
            },
            {
              type: "highlight",
              ids: ["pt"],
              style: "focus",
            },
          ],
        },
        {
          beat_id: "paging_b3",
          speech_text: "Combine the frame number with the page offset to compute the physical address.",
          actions: [
            {
              type: "add_node",
              id: "eq_pa",
              kind: "equation",
              label: "Physical Address Formula",
              content: "PA = \\text{Frame} \\times \\text{PageSize} + \\text{Offset}",
              zone: "bottom",
            },
            {
              type: "add_node",
              id: "code_pa",
              kind: "code",
              label: "Address Calc",
              content: "uint32_t pa = (pte.frame << 12) | offset;",
              zone: "right",
            },
            {
              type: "add_node",
              id: "note_offset",
              kind: "note",
              label: "Offset bits never change during translation.",
              zone: "right",
            },
            {
              type: "annotate",
              target_id: "pt",
              text: "VPN 1 maps to Frame 9",
            },
          ],
        },
      ],
    },
  },
  avl_rl_rotation: {
    id: "avl_rl_rotation",
    title: "AVL RL Rotation",
    filename: "avl_rl_rotation.excalidraw",
    turn: {
      topic: "AVL Right-Left Double Rotation",
      beats: [
        {
          beat_id: "avl_b1",
          speech_text: "Inserting 20 into 10 -> 30 creates a Right-Left imbalance at node 10.",
          actions: [
            {
              type: "add_node",
              id: "n10",
              kind: "ellipse",
              label: "10 (BF = -2)",
              zone: "center",
            },
            {
              type: "add_node",
              id: "n30",
              kind: "ellipse",
              label: "30 (BF = +1)",
              zone: "right",
            },
            {
              type: "add_node",
              id: "n20",
              kind: "ellipse",
              label: "20 (new)",
              zone: "center",
            },
            {
              type: "connect",
              from_id: "n10",
              to_id: "n30",
              label: "R",
            },
            {
              type: "connect",
              from_id: "n30",
              to_id: "n20",
              label: "L",
            },
            {
              type: "highlight",
              ids: ["n10"],
              style: "warn",
            },
          ],
        },
        {
          beat_id: "avl_b2",
          speech_text: "After right-rotating 30 and left-rotating 10, 20 becomes the balanced root.",
          actions: [
            {
              type: "replace_simplified",
              actions: [
                {
                  type: "add_node",
                  id: "root_20",
                  kind: "ellipse",
                  label: "20 (BF = 0)",
                  zone: "header",
                },
                {
                  type: "add_node",
                  id: "left_10",
                  kind: "ellipse",
                  label: "10 (BF = 0)",
                  zone: "left",
                },
                {
                  type: "add_node",
                  id: "right_30",
                  kind: "ellipse",
                  label: "30 (BF = 0)",
                  zone: "right",
                },
                {
                  type: "connect",
                  from_id: "root_20",
                  to_id: "left_10",
                  label: "L",
                },
                {
                  type: "connect",
                  from_id: "root_20",
                  to_id: "right_30",
                  label: "R",
                },
                {
                  type: "highlight",
                  ids: ["root_20", "left_10", "right_30"],
                  style: "success",
                },
                {
                  type: "annotate",
                  target_id: "root_20",
                  text: "Balanced in O(1) rotations",
                },
              ],
            },
          ],
        },
      ],
    },
  },
  risc_pipeline: {
    id: "risc_pipeline",
    title: "RISC Pipeline",
    filename: "risc_pipeline.excalidraw",
    turn: {
      topic: "5-Stage RISC Pipeline & Forwarding Branch",
      beats: [
        {
          beat_id: "pipe_b1",
          speech_text: "Instructions flow through IF, ID, EX, MEM, and WB stages.",
          actions: [
            {
              type: "add_node",
              id: "st_if",
              kind: "box",
              label: "IF: Fetch",
              zone: "header",
            },
            {
              type: "add_node",
              id: "st_id",
              kind: "box",
              label: "ID: Decode",
              zone: "header",
            },
            {
              type: "add_node",
              id: "st_ex",
              kind: "box",
              label: "EX: Execute",
              zone: "header",
            },
            {
              type: "connect",
              from_id: "st_if",
              to_id: "st_id",
            },
            {
              type: "connect",
              from_id: "st_id",
              to_id: "st_ex",
            },
            {
              type: "highlight",
              ids: ["st_ex"],
              style: "warn",
            },
          ],
        },
        {
          beat_id: "pipe_b2",
          speech_text: "Let's branch aside to inspect how EX->EX forwarding avoids a RAW stall.",
          actions: [
            {
              type: "open_branch",
              title: "RAW Data Hazard Forwarding",
            },
            {
              type: "add_node",
              id: "fwd_alu",
              kind: "box",
              label: "EX/MEM Latch\n(ALU Result)",
              zone: "left",
            },
            {
              type: "add_node",
              id: "fwd_mux",
              kind: "diamond",
              label: "ALU Input MUX",
              zone: "center",
            },
            {
              type: "connect",
              from_id: "fwd_alu",
              to_id: "fwd_mux",
              label: "bypass path",
            },
            {
              type: "add_node",
              id: "fwd_note",
              kind: "note",
              label: "Zero bubbles needed for ALU->ALU dependency.",
              zone: "right",
            },
          ],
        },
        {
          beat_id: "pipe_b3",
          speech_text: "Closing the branch restores the main 5-stage pipeline diagram.",
          actions: [
            {
              type: "close_branch",
            },
            {
              type: "highlight",
              ids: ["st_ex"],
              style: "success",
            },
            {
              type: "annotate",
              target_id: "st_ex",
              text: "Forwarding resolved RAW hazard",
            },
          ],
        },
      ],
    },
  },
};

export const MOCK_LESSON_LIST: MockLessonSpec[] = [
  MOCK_LESSONS.os_paging,
  MOCK_LESSONS.avl_rl_rotation,
  MOCK_LESSONS.risc_pipeline,
];
