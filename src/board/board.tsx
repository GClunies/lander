import { render, useKeyboard, useRenderer } from "@opentui/solid";

function Board() {
  const renderer = useRenderer();
  useKeyboard((key) => {
    if (key.name === "q") renderer.destroy();
  });
  return (
    <box flexDirection="column" flexGrow={1}>
      <box border title="Lander" flexGrow={1} padding={1}>
        <text>No Repos yet.</text>
      </box>
      <text>q quit</text>
    </box>
  );
}

export function openBoard(): Promise<void> {
  return render(() => <Board />);
}
