'use client'

import * as React from 'react'
import { Check, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import type { AiPreset, AiStatus } from '@/lib/bridge/ai'
import { action, message } from './api'

export function VerifierPanel({
  status,
  presets,
  onClose,
  onSaved,
}: {
  status: AiStatus
  presets: AiPreset[]
  onClose(): void
  onSaved(): void
}) {
  const [preset, setPreset] = React.useState(status.baseUrl ? status.preset : 'openrouter')
  const [baseUrl, setBaseUrl] = React.useState(status.baseUrl || presets[0]?.baseUrl || '')
  const [model, setModel] = React.useState(status.model || presets[0]?.model || '')
  const [apiKey, setApiKey] = React.useState('')
  const [enabled, setEnabled] = React.useState(status.baseUrl ? status.enabled : true)
  const [models, setModels] = React.useState<string[]>([])
  const [busy, setBusy] = React.useState<'' | 'test' | 'models' | 'save'>('')
  const [error, setError] = React.useState('')
  const [result, setResult] = React.useState('')
  const current = presets.find((item) => item.id === preset)
  // The saved key only applies while the endpoint is the one it was saved for.
  const keySaved = status.hasKey && baseUrl.trim().replace(/\/+$/, '') === status.baseUrl
  const form = { preset, baseUrl, model, apiKey }
  const run = async (kind: 'test' | 'models' | 'save', fn: () => Promise<void>) => {
    setBusy(kind)
    setError('')
    setResult('')
    try {
      await fn()
    } catch (err) {
      setError(message(err, 'The request failed. Try again.'))
    } finally {
      setBusy('')
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto overscroll-contain sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Verifier model</DialogTitle>
          <DialogDescription>
            A language model that checks each recording is the original release: the original
            album, artist and year, not a compilation, remix, live version or cover. Any
            OpenAI-compatible endpoint works. A small, fast model is enough.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            void run('save', async () => {
              await action('ai-save', { ...form, enabled })
              onSaved()
            })
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="ai-preset">Provider</Label>
            <Select
              value={preset}
              onValueChange={(id) => {
                const next = presets.find((item) => item.id === id)
                setPreset(id)
                setModels([])
                if (next && id !== 'custom') {
                  setBaseUrl(next.baseUrl)
                  setModel(next.model)
                }
              }}
            >
              <SelectTrigger id="ai-preset">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {presets.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {current?.note && <p className="form-help">{current.note}</p>}
          </div>
          <div className="space-y-2">
            <Label htmlFor="ai-url">Base URL</Label>
            <Input
              id="ai-url"
              type="url"
              inputMode="url"
              value={baseUrl}
              onChange={(event) => {
                setBaseUrl(event.target.value)
                setPreset('custom')
              }}
              placeholder="https://example.com/v1…"
              autoComplete="off"
              spellCheck={false}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="ai-key">API key{current?.keyless ? ' (optional)' : ''}</Label>
            <Input
              id="ai-key"
              type="password"
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              placeholder={keySaved ? 'Saved. Leave blank to keep it…' : 'sk-…'}
              autoComplete="off"
              spellCheck={false}
              aria-describedby="ai-key-help"
            />
            <p id="ai-key-help" className="form-help">
              Stored on this server with owner-only permissions and never sent back to the
              browser. Changing the base URL discards a saved key.
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="ai-model">Model</Label>
            <div className="flex gap-2">
              <Input
                id="ai-model"
                value={model}
                onChange={(event) => setModel(event.target.value)}
                list="ai-models"
                placeholder="Model name…"
                autoComplete="off"
                spellCheck={false}
                required
              />
              <datalist id="ai-models">
                {models.map((id) => (
                  <option key={id} value={id} />
                ))}
              </datalist>
              <Button
                type="button"
                variant="outline"
                disabled={Boolean(busy) || !baseUrl.trim()}
                onClick={() =>
                  void run('models', async () => {
                    const body = await action<{ models: string[] }>('ai-models', form)
                    setModels(body.models)
                    setResult(
                      body.models.length
                        ? `${body.models.length} models available. Start typing in the Model field to pick one.`
                        : 'The endpoint listed no models. Type the model name.',
                    )
                  })
                }
              >
                {busy === 'models' && <Loader2 className="animate-spin" aria-hidden="true" />}
                List models
              </Button>
            </div>
          </div>
          <div className="option-row">
            <div>
              <Label htmlFor="ai-enabled">Use the verifier during checks</Label>
              <p className="form-help">
                When off, only the built-in rules run. Each recording is sent once; its
                title, artist, album and year leave this server.
              </p>
            </div>
            <Switch id="ai-enabled" checked={enabled} onCheckedChange={setEnabled} />
          </div>
          <div aria-live="polite">
            {error && (
              <p role="alert" className="form-error">
                {error}
              </p>
            )}
            {result && (
              <p className="form-result">
                <Check className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                {result}
              </p>
            )}
          </div>
          <DialogFooter className="gap-2 sm:justify-between">
            <Button
              type="button"
              variant="outline"
              disabled={Boolean(busy) || !baseUrl.trim() || !model.trim()}
              onClick={() =>
                void run('test', async () => {
                  const body = await action<{ message: string }>('ai-test', form)
                  setResult(body.message)
                })
              }
            >
              {busy === 'test' && <Loader2 className="animate-spin" aria-hidden="true" />}
              {busy === 'test' ? 'Testing…' : 'Test connection'}
            </Button>
            <div className="flex gap-2">
              <Button type="button" variant="outline" disabled={Boolean(busy)} onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" disabled={Boolean(busy)}>
                {busy === 'save' && <Loader2 className="animate-spin" aria-hidden="true" />}
                Save verifier
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
