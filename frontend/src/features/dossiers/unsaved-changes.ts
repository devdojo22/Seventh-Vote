type UnloadTarget = Pick<Window, 'addEventListener' | 'removeEventListener'>;

export function warnBeforeUnload(target: UnloadTarget, isSaved: () => boolean): () => void {
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    if (isSaved()) return;
    event.preventDefault();
    event.returnValue = true;
  };
  target.addEventListener('beforeunload', onBeforeUnload);
  return () => target.removeEventListener('beforeunload', onBeforeUnload);
}
