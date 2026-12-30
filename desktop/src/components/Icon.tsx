const paths = {
  chat:"M21 11.5c0 5-4 9-9 9a10 10 0 0 1-4-.8L3 21l1.3-4.6a9 9 0 1 1 16.7-4.9Z",
  plugin:"M4 4h6a2.4 2.4 0 1 1 4 0h6v6a2.4 2.4 0 1 0 0 4v6h-6a2.4 2.4 0 1 0-4 0H4v-6a2.4 2.4 0 1 1 0-4Z",
  wallet:"M20 9V7H5a2 2 0 0 1 0-4h13v4M3 5v13a2 2 0 0 0 2 2h15v-5m1-5h-5a2.5 2.5 0 0 0 0 5h5Z",
  library:"M3 4h4v16H3zM10 4h3v16h-3zm6 1 3-1 3 15-3 1Z",
  terminal: "M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm3 5 3 3-3 3m6 0h4",
  trash: "M3 6h18m-12 0V3h6v3M6 6l1 15h10l1-15m-8 4v7m4-7v7",
  search: "M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0Zm-2 5.5 5 5",
  refresh: "M20 5v5h-5M4 19v-5h5M4 9a8.5 8.5 0 0 1 16 1M20 15a8.5 8.5 0 0 1-16-1",
  import: "M12 15V3m-5 5 5-5 5 5M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5",
  shield: "m12 3 8 3v6q0 5-8 10-8-5-8-10V6l8-3Zm-4 9 3 3 5-6",
  key: "M14 14a6 6 0 1 0-4-4l-7 7v4h4v-3h3v-2l2-2ZM16 8h.2",
  slide: "M3 4h18M5 4v12h14V4m-7 12v5m-4 0 4-3 4 3M9 12l3-3 2 2 2-2",
  chart: "M4 3v17h17M9 15v-4m5 4V5m5 10V8",
  code: "m8 7-5 5 5 5m8-10 5 5-5 5m-3-14-3 18",
  branch: "M8 5a2 2 0 1 0-4 0 2 2 0 1 0 4 0ZM6 7v10m2 2a2 2 0 1 0-4 0 2 2 0 1 0 4 0ZM20 6a2 2 0 1 0-4 0 2 2 0 1 0 4 0Zm-2 2c0 7-12 3-12 9",
  book: "M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1Zm0 0v14",
  pulse: "M2 12h5l3-8 4 16 3-8h5",
  layers: "m12 3 10 5-10 5L2 8l10-5ZM2 12l10 5 10-5M2 16l10 5 10-5",
  back: "M19 12H5m6-6-6 6 6 6",
  forward: "M5 12h14m-6-6 6 6-6 6",
  sidebar: "M4 4h16v16H4V4ZM9 4v16",
  plus: "M12 5v14M5 12h14",
  compose: "M12 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-7M16 3l5 5-10 10-4 1 1-4L18 5M14 5l5 5",
  folder: "M3 7V5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7Z",
  settings: "m9 3-.8 3-2.9.8-2.2 2.7L5 12l-1.9 2.5 2.2 2.7 2.9.8L9 21h6l.8-3 2.9-.8 2.2-2.7L19 12l1.9-2.5-2.2-2.7-2.9-.8L15 3H9ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  changes: "M5 3v18M12 6h8M12 12h8M12 18h8",
  task: "m4 7 2 2 4-4M13 7h7M4 16l2 2 4-4M13 16h7",
  context: "M4 4h16v16H4V4ZM9 4v16M13 9h3M13 13h3",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  chevron: "m8 10 4 4 4-4",
  open: "M14 3h7v7M21 3 10 14M10 3H4a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1v-6"
};

export function Icon({name}: {name:keyof typeof paths}) {
  return <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}
