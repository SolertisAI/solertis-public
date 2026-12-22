export function isNotebookFile(filename: string): boolean {
  return filename.endsWith(".ipynb");
}
