import type { DiagramDocument } from '@diagrav/core';
import { Badge, Button, CodeBlock, Dialog, Inline, toast } from 'jenni-react';
import { useMemo } from 'react';

export interface JsonViewerModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  doc: DiagramDocument;
  onDownload: () => void;
}

export function JsonViewerModal({
  open,
  onOpenChange,
  doc,
  onDownload,
}: JsonViewerModalProps) {
  const formatted = useMemo(() => (open ? JSON.stringify(doc, null, 2) : ''), [open, doc]);
  const lineCount = useMemo(() => (formatted ? formatted.split('\n').length : 0), [formatted]);
  const sizeKb = (new Blob([formatted]).size / 1024).toFixed(1);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={
        <Inline gap="inline" align="center">
          <span>Diagram JSON</span>
          <Badge variant="soft" tone="accent" size="sm">
            schema v{doc.schemaVersion}
          </Badge>
          <Badge variant="soft" tone="neutral" size="sm">
            {doc.nodes.length} nodes · {doc.edges.length} edges
          </Badge>
          <Badge variant="soft" tone="neutral" size="sm">
            {lineCount} lines · {sizeKb} KB
          </Badge>
        </Inline>
      }
      footer={({ close }) => (
        <Inline justify="between" align="center" style={{ width: '100%' }}>
          <span style={{ fontSize: 12, color: 'var(--j-fg-muted)' }}>
            Canonical <code>.diagrav.json</code> format
          </span>
          <Inline gap="inline" align="center">
            <Button size="sm" variant="outline" icon="download" onClick={onDownload}>
              Download .diagrav.json
            </Button>
            <Button size="sm" variant="solid" default onClick={close}>
              Close
            </Button>
          </Inline>
        </Inline>
      )}
    >
      <CodeBlock
        code={formatted}
        language="json"
        filename="diagram.diagrav.json"
        lineNumbers
        copyable
        maxHeight="62vh"
        onCopy={() => toast.success('Copied diagram JSON')}
      />
    </Dialog>
  );
}
