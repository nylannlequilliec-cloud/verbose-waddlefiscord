<script lang="ts">
  // Icônes reprises de la preview (traits 24×24).
  let { name, size = 20, sw = 2, cls = '', fill = 'none' }: { name: string; size?: number; sw?: number; cls?: string; fill?: string } = $props()
</script>

<svg class={cls} width={size} height={size} viewBox="0 0 24 24" {fill} stroke="currentColor" stroke-width={sw} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  {#if name === 'chat'}<path d="M4 5h16v11H9l-5 4z" />
  {:else if name === 'phone'}<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" />
  {:else if name === 'coms'}<rect x="3" y="4" width="18" height="6" rx="2" /><rect x="3" y="14" width="18" height="6" rx="2" />
  {:else if name === 'palette'}<path d="M12 3a9 9 0 0 0 0 18c1.2 0 1.8-.8 1.8-1.7 0-1.2-1-1.6-1-2.6 0-.9.7-1.5 1.6-1.5H17a4 4 0 0 0 4-4c0-4.6-4-8.2-9-8.2z" /><circle cx="7.5" cy="11" r="1.2" /><circle cx="10.5" cy="7.5" r="1.2" /><circle cx="15" cy="7.5" r="1.2" />
  {:else if name === 'bell'}<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4" />
  {:else if name === 'gear'}<circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2" />
  {:else if name === 'search'}<circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
  {:else if name === 'swap'}<path d="M7 4 3 8l4 4M3 8h14M17 20l4-4-4-4M21 16H7" />
  {:else if name === 'mic'}<rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
  {:else if name === 'headset'}<path d="M4 15v-3a8 8 0 0 1 16 0v3" /><path d="M4 15h3v5H5a1 1 0 0 1-1-1zM20 15h-3v5h2a1 1 0 0 0 1-1z" />
  {:else if name === 'hangup'}<path d="M3 14c5-4 13-4 18 0l-2 3-4-1v-2a10 10 0 0 0-6 0v2l-4 1z" />
  {:else if name === 'camera'}<rect x="3" y="6" width="13" height="12" rx="2" /><path d="m16 10 5-3v10l-5-3" />
  {:else if name === 'screen'}<rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" />
  {:else if name === 'download'}<path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
  {:else if name === 'plus'}<path d="M12 5v14M5 12h14" />
  {:else if name === 'chev'}<path d="m6 9 6 6 6-6" />
  {:else if name === 'check'}<path d="m5 12 5 5 9-10" />
  {:else if name === 'star'}<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z" />
  {:else if name === 'folder'}<path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
  {:else if name === 'logout'}<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l-5-5 5-5M5 12h11" />
  {:else if name === 'smile'}<circle cx="12" cy="12" r="9" /><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01" />
  {:else if name === 'reply'}<path d="M10 8 5 12l5 4" /><path d="M5 12h9a5 5 0 0 1 5 5v1" />
  {:else if name === 'edit'}<path d="M4 20h4L19 9l-4-4L4 16z" /><path d="m13.5 6.5 4 4" />
  {:else if name === 'trash'}<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
  {:else if name === 'copy'}<rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a1 1 0 0 1 1-1h9" />
  {:else if name === 'x'}<path d="M6 6l12 12M18 6 6 18" />
  {:else if name === 'down'}<path d="M12 5v14M6 13l6 6 6-6" />
  {:else if name === 'user'}<circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" />
  {:else if name === 'users'}<circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14.5a6.5 6.5 0 0 1 3.5 5.5" />
  {:else if name === 'dots'}<circle cx="5" cy="12" r="1.4" /><circle cx="12" cy="12" r="1.4" /><circle cx="19" cy="12" r="1.4" />
  {:else if name === 'pin'}<path d="M9 3h6l-1 6 4 3v2H6v-2l4-3zM12 14v7" />
  {:else if name === 'lock'}<rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" />
  {:else if name === 'shield'}<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z" />
  {:else if name === 'hash'}<path d="M5 9h15M4 15h15M10 3 8 21M16 3l-2 18" />
  {:else if name === 'speaker'}<path d="M4 9h4l5-4v14l-5-4H4z" /><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" />
  {:else if name === 'clock'}<circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" />
  {:else if name === 'micoff'}<rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3M4 4l16 16" />
  {:else if name === 'image'}<rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="2" /><path d="m21 16-5-5-9 9" />
  {:else if name === 'list'}<path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01" />
  {:else if name === 'callin'}<path d="M17 7 7 17M7 9v8h8" />
  {:else if name === 'callout'}<path d="M7 17 17 7M9 7h8v8" />
  {:else if name === 'callmiss'}<path d="m4 7 6 6 4-4 6 6M20 10v5h-5" />
  {:else if name === 'grip'}<circle cx="9" cy="6" r="1.2" /><circle cx="15" cy="6" r="1.2" /><circle cx="9" cy="12" r="1.2" /><circle cx="15" cy="12" r="1.2" /><circle cx="9" cy="18" r="1.2" /><circle cx="15" cy="18" r="1.2" />
  {:else if name === 'belloff'}<path d="M9 5.3A6 6 0 0 1 18 11v4M6 11v5l-2 2h12M10 21h4M3 3l18 18" />
  {/if}
</svg>
