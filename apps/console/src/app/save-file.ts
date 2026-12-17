/** Hands text to the browser as a download named `name`. */
export function saveFile(name: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  // After the click's task, so the browser has started the download before the URL goes.
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 0);
}
