import type {BilingualDialogueScript, MilitaryRepoItem} from './types';

/**
 * Bilingual Spanish & Portuguese Airlift, Logistics, Supply Chain, Deployable Servers / IT Networks,
 * Coalition Interoperability entries, PLUS 6 offline bilingual operational radio & conversation scripts.
 */
export const LOGISTICS_AND_INTEROP_ITEMS: MilitaryRepoItem[] = [
  // =========================================================================
  // AIRLIFT, LOGISTICS & SUPPLY CHAIN
  // =========================================================================
  {
    id: 'log-airlift-loadmaster',
    specialty: 'logistics_it',
    domain: 'aviation_logistics',
    kind: 'term',
    english: 'tactical / strategic airlift & loadmaster',
    aliases: ['airlift', 'loadmaster', 'cargo aircraft', 'transport', 'pallet', '463l'],
    register: 'Air Force Logistics',
    es: {
      term: 'transporte aéreo táctico y estratégico / maestro de carga (loadmaster)',
      alt: 'paletizado de carga / rampa de carga',
      note: 'Loadmaster manages weight-and-balance, tie-downs, and ramp loading.',
      example: 'El maestro de carga verificó el trincado de los seis palés antes de cerrar la rampa.',
    },
    pt: {
      term: 'transporte aéreo logístico / mestre de carga (loadmaster)',
      alt: 'paletização de carga / rampa traseira',
      note: 'Core C-130 / KC-390 airlift crew terminology.',
      example: 'O mestre de carga conferiu a amarração dos paletes e liberou o embarque.',
    },
  },
  {
    id: 'log-weight-balance-hazmat',
    specialty: 'logistics_it',
    domain: 'aviation_logistics',
    kind: 'term',
    english: 'weight and balance / center of gravity / hazardous cargo (HAZMAT)',
    aliases: [
      'weight and balance',
      'center of gravity',
      'cg',
      'hazmat',
      'dangerous goods',
      'manifest',
      'cargo manifest',
    ],
    register: 'Airlift Operations',
    es: {
      term: 'peso y balanceo / centro de gravedad / carga peligrosa (HAZMAT)',
      alt: 'manifiesto de carga y pasajeros',
      note: 'Hazardous cargo requires signed declarations before loading.',
      example:
        'Necesitamos el manifiesto actualizado y la declaración de carga peligrosa para calcular peso y balanceo.',
    },
    pt: {
      term: 'peso e balanceamento / centro de gravidade / carga perigosa (HAZMAT)',
      alt: 'manifesto de carga e passageiros',
      note: 'Mandatory pre-departure ramp documentation.',
      example: 'Ajustamos a posição das caixas para manter o centro de gravidade dentro dos limites.',
    },
  },
  {
    id: 'log-dip-clear-ppr',
    specialty: 'logistics_it',
    domain: 'aviation_logistics',
    kind: 'term',
    english: 'diplomatic clearance / overflight permit / PPR (Prior Permission Required)',
    aliases: ['dip clearance', 'diplomatic clearance', 'overflight', 'landing permit', 'ppr', 'slot time', 'mog'],
    register: 'Coalition Airlift / Basing',
    es: {
      term: 'permiso diplomático de sobrevuelo / autorización previa (PPR)',
      alt: 'franja horaria (slot) / capacidad máxima en plataforma (MOG)',
      note: 'MOG (Maximum on Ground) limits how many large aircraft a ramp can service at once.',
      example: 'Confirmamos el permiso de sobrevuelo y el número PPR con la base aérea anfitriona.',
    },
    pt: {
      term: 'autorização diplomática de sobrevoo / permissão prévia (PPR)',
      alt: 'slot de pouso / capacidade máxima de pátio (MOG)',
      note: 'Essential for international military airlift planning.',
      example: 'A autorização de sobrevoo foi aprovada, mas a capacidade de pátio restringe o tempo em solo.',
    },
  },
  {
    id: 'log-pol-fuel',
    specialty: 'logistics_it',
    domain: 'aviation_logistics',
    kind: 'term',
    english: 'POL (petroleum, oils, lubricants) / jet fuel (JP-8 / Jet A-1)',
    aliases: ['pol', 'jet fuel', 'jp8', 'jp-8', 'jet a1', 'fuel truck', 'bowser', 'refueler'],
    register: 'Logistics / Sustainment',
    es: {
      term: 'combustibles y lubricantes (POL) / combustible de aviación (JP-8 / Jet A-1)',
      alt: 'camión cisterna de combustible / punto de abastecimiento',
      note: 'Confirm fuel grade and additive specs (FSII) with host-nation POL teams.',
      example: 'Solicitamos doce mil libras de combustible Jet A-1 con camión cisterna en plataforma.',
    },
    pt: {
      term: 'combustíveis e lubrificantes (POL) / querosene de aviação (QAV-1 / JP-8)',
      alt: 'caminhão-tanque / abastecimento de pista',
      note: 'QAV-1 is the standard Brazilian Air Force term for Jet A-1 aviation kerosene.',
      example: 'O caminhão de QAV-1 já está posicionado para abastecer a aeronave de carga.',
    },
  },
  {
    id: 'log-supply-chain',
    specialty: 'logistics_it',
    domain: 'aviation_logistics',
    kind: 'term',
    english: 'supply chain / resupply / inventory / customs clearance',
    aliases: ['supply chain', 'resupply', 'inventory', 'customs', 'requisition', 'warehouse', 'depot', 'sustainment'],
    register: 'Military Logistics',
    es: {
      term: 'cadena de suministro / reabastecimiento / despacho aduanero',
      alt: 'requisición de material / depósito logístico / sostenimiento',
      note: 'Customs/SOFA clearance is often the #1 bottleneck in multinational deployments.',
      example: 'El enlace logístico agilizó el despacho aduanero de los repuestos en el aeropuerto.',
    },
    pt: {
      term: 'cadeia de suprimentos / ressuprimento / desembaraço alfandegário',
      alt: 'requisição de material / depósito logístico / sustentação',
      note: '"Desembaraço alfandegário" = customs clearance for exercise equipment.',
      example: 'A equipe logística coordenou o ressuprimento e o desembaraço alfandegário das peças.',
    },
  },
  {
    id: 'log-airdrop-cds',
    specialty: 'logistics_it',
    domain: 'aviation_logistics',
    kind: 'term',
    english: 'airdrop / drop zone (DZ) / container delivery system (CDS)',
    aliases: ['airdrop', 'drop zone', 'dz', 'cds', 'parachute supply', 'resupply drop'],
    register: 'Tactical Airlift',
    es: {
      term: 'lanzamiento aéreo de carga / zona de lanzamiento (DZ)',
      alt: 'sistema de entrega por contenedores (CDS) / paracaídas de carga',
      note: 'Used for humanitarian relief (HADR) and remote troop resupply.',
      example: 'El equipo en tierra confirmó viento en superficie antes del lanzamiento aéreo de carga.',
    },
    pt: {
      term: 'lançamento aéreo de carga / zona de lançamento (ZL)',
      alt: 'fardo com paraquedas / ressuprimento aéreo',
      note: 'ZL ("Zona de Lançamento") is the official Brazilian acronym for DZ.',
      example: 'A aeronave realizou o lançamento preciso de suprimentos na zona de lançamento.',
    },
  },

  // =========================================================================
  // DEPLOYABLE SERVERS, MISSION NETWORKS & IT/COMMS INFRASTRUCTURE
  // =========================================================================
  {
    id: 'it-server-rack',
    specialty: 'logistics_it',
    domain: 'c2_comms',
    kind: 'term',
    english: 'deployable server / server rack / mission network node',
    aliases: ['server', 'servers', 'server rack', 'comms node', 'mission network', 'tactical network', 'data center'],
    register: 'Tactical IT / Cyber Comms',
    es: {
      term: 'servidor desplegable / bastidor de servidores / nodo de red de misión',
      alt: 'infraestructura de red / centro de datos táctico',
      note: 'Used when standing up deployable C2, ISR PED, or coalition network enclaves.',
      example: 'Instalamos el bastidor de servidores desplegables con respaldo eléctrico en la carpa de mando.',
    },
    pt: {
      term: 'servidor desdobrável / rack de servidores / nó de rede de missão',
      alt: 'infraestrutura de TI / centro de dados tático',
      note: 'Standard Brazilian Air Force IT/comms terminology ("desdobrável" = deployable).',
      example: 'O nó de rede de missão entrou em operação após a configuração dos servidores.',
    },
  },
  {
    id: 'it-link-outage-failover',
    specialty: 'logistics_it',
    domain: 'c2_comms',
    kind: 'phrase',
    english: 'network outage / link down / failover to backup circuit',
    aliases: [
      'server down',
      'outage',
      'link down',
      'failover',
      'redundancy',
      'backup link',
      'reboot',
      'restore service',
    ],
    register: 'IT / Comms Operations',
    es: {
      term: 'caída de red / enlace caído / conmutación a circuito de respaldo',
      alt: 'redundancia / reiniciar servidor / restablecer el servicio',
      note: 'Crisp troubleshooting language for joint comms watch officers.',
      example: 'El enlace principal cayó por corte eléctrico; activamos la conmutación al circuito satelital.',
    },
    pt: {
      term: 'queda de rede / enlace fora do ar / migração para circuito reserva (failover)',
      alt: 'redundância / reiniciar servidor / restabelecer o serviço',
      note: 'Clear phrasing for NOC/comms-squadron coordination.',
      example: 'Detectamos queda no servidor de dados e acionamos imediatamente o circuito reserva.',
    },
  },
  {
    id: 'it-bandwidth-latency',
    specialty: 'logistics_it',
    domain: 'c2_comms',
    kind: 'term',
    english: 'bandwidth / latency / packet loss / throughput',
    aliases: ['bandwidth', 'latency', 'lag', 'packet loss', 'throughput', 'bitrate', 'saturation'],
    register: 'Networks / SATCOM',
    es: {
      term: 'ancho de banda / latencia / pérdida de paquetes',
      alt: 'saturación del enlace / tasa de transferencia',
      note: 'Critical when streaming ISR full-motion video over constrained SATCOM.',
      example: 'La transmisión de video consumió el ancho de banda disponible y elevó la latencia.',
    },
    pt: {
      term: 'largura de banda / latência / perda de pacotes',
      alt: 'saturação do enlace / taxa de transmissão',
      note: 'Standard network engineering terms in Portuguese.',
      example: 'Precisamos priorizar largura de banda para os fluxos de comando e vídeo IVR.',
    },
  },
  {
    id: 'it-router-fiber-power',
    specialty: 'logistics_it',
    domain: 'c2_comms',
    kind: 'term',
    english: 'router, switch, fiber optic cable & UPS power backup',
    aliases: ['router', 'switch', 'fiber optic', 'ethernet', 'ups', 'generator', 'patch panel', 'firewall'],
    register: 'IT / Comms Logistics',
    es: {
      term: 'enrutador (router), conmutador (switch), fibra óptica y respaldo UPS',
      alt: 'panel de conexiones / cortafuegos (firewall) / generador',
      note: 'Essential for setting up coalition liaison desks and TOC networks.',
      example: 'Verifique la fibra óptica entre el conmutador principal y el cortafuegos del enclave.',
    },
    pt: {
      term: 'roteador, switch, fibra óptica e nobreak (UPS)',
      alt: 'patch panel / firewall / gerador de energia',
      note: 'In Brazil, a UPS battery backup is universally called "nobreak".',
      example: 'Os servidores permaneceram ativos no nobreak até a entrada do gerador.',
    },
  },
  {
    id: 'it-data-sync-access',
    specialty: 'logistics_it',
    domain: 'c2_comms',
    kind: 'phrase',
    english: 'user credentials / network permissions / firewall port / sync logs',
    aliases: ['login', 'permissions', 'credentials', 'whitelist', 'port', 'ip address', 'vpn', 'tunnel'],
    register: 'IT Support / Cyber',
    es: {
      term: 'credenciales de acceso / permisos de red / puerto del cortafuegos / túnel VPN',
      alt: 'dirección IP / sincronizar registros / soporte técnico',
      note: 'Everyday interoperability friction when onboarding coalition liaison officers.',
      example: 'Solicitamos habilitar el puerto y las credenciales de acceso para los enlaces aliados.',
    },
    pt: {
      term: 'credenciais de acesso / permissões de rede / porta do firewall / túnel VPN',
      alt: 'endereço IP / sincronização de logs / suporte de TI',
      note: 'Routine coordination with host-nation communications squadrons.',
      example: 'O suporte de TI liberou as credenciais de acesso na rede de exercício.',
    },
  },

  // =========================================================================
  // COALITION INTEROPERABILITY, CAOC, ATO & LIAISON
  // =========================================================================
  {
    id: 'iop-caoc-ato-aco',
    specialty: 'logistics_it',
    domain: 'delegation_hosting',
    kind: 'term',
    english: 'CAOC / Air Tasking Order (ATO) / Airspace Control Order (ACO) / SPINS',
    aliases: [
      'caoc',
      'aoc',
      'ato',
      'aco',
      'spins',
      'air tasking order',
      'special instructions',
      'master air attack plan',
    ],
    register: 'Combined Air Operations',
    es: {
      term: 'Centro Combinado de Operaciones Aéreas (CAOC) / Orden de Tareas Aéreas (ATO)',
      alt: 'Orden de Control del Espacio Aéreo (ACO) / Instrucciones Especiales (SPINS)',
      note: 'The daily operational heartbeat of any combined Air Force exercise or campaign.',
      example: 'Los horarios de despegue y frecuencias figuran en la Orden de Tareas Aéreas (ATO) y las SPINS.',
    },
    pt: {
      term: 'Centro Combinado de Operações Aéreas (CAOC) / Ordem de Tarefa Aérea (ATO)',
      alt: 'Ordem de Controle do Espaço Aéreo (ACO) / Instruções Especiais (SPINS)',
      note: 'Used directly in CRUZEX and other multinational air exercises.',
      example: 'Recebemos a ATO de amanhã com todas as missões, frequências e SPINS atualizadas.',
    },
  },
  {
    id: 'iop-lno-interop',
    specialty: 'logistics_it',
    domain: 'delegation_hosting',
    kind: 'term',
    english: 'liaison officer (LNO) / interoperability / combined vs. joint',
    aliases: ['lno', 'liaison', 'interoperability', 'coalition', 'combined', 'joint', 'partner nation', 'stanag'],
    register: 'Coalition Operations',
    es: {
      term: 'oficial de enlace (LNO) / interoperabilidad / operaciones combinadas y conjuntas',
      alt: 'estándares OTAN (STANAG) / fuerza multinacional',
      note: 'Joint ("conjunto") = multiple services of one nation; Combined ("combinado") = multinational.',
      example: 'El oficial de enlace garantiza la interoperabilidad técnica durante operaciones combinadas.',
    },
    pt: {
      term: 'oficial de ligação (LNO) / interoperabilidade / operações combinadas e conjuntas',
      alt: 'padrões OTAN (STANAG) / força multinacional',
      note: '"Conjunto" = multi-service; "combinado" = multinational coalition.',
      example: 'O oficial de ligação alinhou os procedimentos de interoperabilidade entre as esquadrilhas.',
    },
  },
  {
    id: 'iop-roe-force-prot',
    specialty: 'logistics_it',
    domain: 'general_policy',
    kind: 'term',
    english: 'rules of engagement (ROE) / force protection / host-nation support',
    aliases: ['roe', 'rules of engagement', 'force protection', 'host nation', 'beddown', 'basing', 'sofa'],
    register: 'Coalition Policy / Security',
    es: {
      term: 'reglas de enfrentamiento (ROE) / protección de la fuerza / apoyo de nación anfitriona',
      alt: 'alojamiento y despliegue (beddown) / acuerdo de estatuto de fuerzas (SOFA)',
      note: 'Foundational vocabulary for bilateral defense coordination and basing briefs.',
      example: 'El apoyo de nación anfitriona cubre seguridad perimetral, combustible y alojamiento de tripulaciones.',
    },
    pt: {
      term: 'regras de engajamento (ROE) / proteção da força / apoio da nação anfitriã',
      alt: 'desdobramento em base / segurança perimetral',
      note: 'Standard bilateral military staff terminology.',
      example: 'Revisamos as regras de engajamento e o plano de proteção da força antes da fase prática.',
    },
  },
  {
    id: 'iop-briefing-debrief',
    specialty: 'logistics_it',
    domain: 'delegation_hosting',
    kind: 'phrase',
    english: 'mass briefing / step time / mission debrief & lessons learned',
    aliases: ['mass brief', 'step time', 'debrief', 'after action review', 'aar', 'lessons learned', 'hotwash'],
    register: 'Air Force Operations',
    es: {
      term: 'briefing general / hora de salida a avión (step) / debriefing y lecciones aprendidas',
      alt: 'revisión después de la acción (AAR) / crítica posvuelo',
      note: 'Every multinational air sortie begins with mass brief and ends with a structured debrief.',
      example: 'El briefing general inicia a las 0700 y el debriefing conjunto será una hora después del aterrizaje.',
    },
    pt: {
      term: 'briefing geral / horário de acionamento / debriefing e lições aprendidas',
      alt: 'análise pós-ação (APA) / crítica pós-voo',
      note: 'Standard squadron rhythm during bilateral air exercises.',
      example: 'Registramos as lições aprendidas de comunicação no debriefing conjunto.',
    },
  },
];

/**
 * 6 realistic, 100% offline bilingual operational radio & conversation scripts
 * for Air Force flight ops, maintenance, JTAC/CAS, ISR, and logistics/IT coordination.
 */
export const OFFLINE_MILITARY_SCRIPTS: BilingualDialogueScript[] = [
  {
    id: 'script-maint-turnaround',
    specialty: 'maintenance',
    domain: 'aviation_logistics',
    title: 'Flight-Line Maintenance Handoff & Hydraulic Fault',
    context:
      'Postflight debrief between pilot and flight-line maintenance lead to isolate a hydraulic leak and keep sortie generation on schedule.',
    keyTerms: {
      es: [
        'inspección posvuelo',
        'fuga hidráulica',
        'unidad reemplazable en línea (LRU)',
        'orden técnica (OT)',
        'plenamente operativo (FMC)',
      ],
      pt: [
        'inspeção pós-voo',
        'vazamento hidráulico',
        'peça crítica (MICAP)',
        'ordem técnica (OT)',
        'plenamente disponível (FMC)',
      ],
    },
    turns: {
      es: [
        {
          speaker: 'Piloto',
          text: 'Buenas tardes, jefe de línea. Durante el descenso tuvimos una caída leve de presión en el sistema hidráulico dos.',
          english:
            'Good afternoon, flight-line chief. During descent we had a slight pressure drop on hydraulic system two.',
        },
        {
          speaker: 'Jefe de Mantenimiento',
          text: 'Recibido. Ya colocamos calzos y cable a tierra. En la inspección posvuelo vimos una fuga hidráulica en el actuador del tren principal.',
          english:
            'Copy. We already put in chocks and grounding wire. On postflight inspection we spotted a hydraulic leak on the main landing gear actuator.',
        },
        {
          speaker: 'Piloto',
          text: '¿Quedamos fuera de servicio para la salida de mañana a las 0600?',
          english: 'Are we non-mission capable for tomorrow’s 0600 sortie?',
        },
        {
          speaker: 'Jefe de Mantenimiento',
          text: 'Tenemos el sello y la manguera en depósito. Si seguimos la orden técnica y control de calidad firma antes de las 2200, la aeronave vuelve a estar plenamente operativa.',
          english:
            'We have the seal and hose in supply. If we follow the tech order and QA signs off before 2200, the aircraft will be back to fully mission capable.',
        },
        {
          speaker: 'Piloto',
          text: 'Excelente. Avíseme tras la prueba de motores en tierra para actualizar la bitácora.',
          english: 'Excellent. Let me know after the engine run-up so we can update the forms.',
        },
      ],
      pt: [
        {
          speaker: 'Piloto',
          text: 'Boa tarde, chefe de linha. Na descida tivemos uma queda leve de pressão no sistema hidráulico dois.',
          english:
            'Good afternoon, flight-line chief. On descent we had a slight pressure drop on hydraulic system two.',
        },
        {
          speaker: 'Chefe de Manutenção',
          text: 'Ciente. Já colocamos os calços e o cabo de aterramento. Na inspeção pós-voo encontramos um vazamento hidráulico no atuador do trem principal.',
          english:
            'Copy. We already placed chocks and grounding cable. On postflight inspection we found a hydraulic leak on the main gear actuator.',
        },
        {
          speaker: 'Piloto',
          text: 'A aeronave vai ficar indisponível para a saída de amanhã às 0600?',
          english: 'Will the aircraft be non-mission capable for tomorrow’s 0600 sortie?',
        },
        {
          speaker: 'Chefe de Manutenção',
          text: 'Temos a vedação no depósito. Seguindo a ordem técnica e com a liberação de controle de qualidade até às 2200, voltamos a ficar plenamente disponíveis.',
          english:
            'We have the seal in supply. Following the tech order and with QA sign-off by 2200, we will be back to fully mission capable.',
        },
        {
          speaker: 'Piloto',
          text: 'Perfeito. Me avise depois da corrida de motores no solo para fecharmos a caderneta.',
          english: 'Perfect. Let me know after the ground engine run-up so we can close out the logbook.',
        },
      ],
    },
  },
  {
    id: 'script-atc-departure',
    specialty: 'flight_ops',
    domain: 'aviation_logistics',
    title: 'Fixed-Wing Radio Check, Taxi & Departure Clearance',
    context: 'Standard coalition airlift/fighter flight checking in on ground and tower frequencies before launch.',
    keyTerms: {
      es: ['prueba de radio', 'fuerte y claro', 'ruede al punto de espera', 'autorizado a despegar', 'nivel de vuelo'],
      pt: ['teste de rádio', 'alto e claro', 'taxie até o ponto de espera', 'autorizado decolagem', 'nível de voo'],
    },
    turns: {
      es: [
        {
          speaker: 'Águila 21',
          text: 'Torre, Águila 21 en plataforma militar, prueba de radio y solicitud de rodaje para plan de vuelo IFR.',
          english: 'Tower, Eagle 21 on military ramp, radio check and taxi request for IFR flight plan.',
        },
        {
          speaker: 'Torre',
          text: 'Águila 21, lo recibo fuerte y claro. Ruede por Alfa hasta el punto de espera y mantenga fuera de la pista 28.',
          english: 'Eagle 21, read you loud and clear. Taxi via Alpha to holding point and hold short of runway 28.',
        },
        {
          speaker: 'Águila 21',
          text: 'Rodando por Alfa, mantenemos fuera de la pista 28. Listos para despegue en dos minutos.',
          english: 'Taxiing via Alpha, holding short runway 28. Ready for departure in two minutes.',
        },
        {
          speaker: 'Torre',
          text: 'Águila 21, viento 270 con 12 nudos, pista 28, autorizado a despegar. Ascienda y mantenga nivel de vuelo dos cuatro cero.',
          english:
            'Eagle 21, wind 270 at 12 knots, runway 28, cleared for takeoff. Climb and maintain flight level 240.',
        },
        {
          speaker: 'Águila 21',
          text: 'Autorizado a despegar pista 28, ascendiendo para nivel de vuelo dos cuatro cero, Águila 21.',
          english: 'Cleared for takeoff runway 28, climbing to flight level 240, Eagle 21.',
        },
      ],
      pt: [
        {
          speaker: 'Águia 21',
          text: 'Torre, Águia 21 no pátio militar, teste de rádio e solicitação de táxi para plano de voo IFR.',
          english: 'Tower, Eagle 21 on military ramp, radio check and taxi request for IFR flight plan.',
        },
        {
          speaker: 'Torre',
          text: 'Águia 21, recebo alto e claro. Taxie via Alfa até o ponto de espera e mantenha fora da pista 28.',
          english: 'Eagle 21, read you loud and clear. Taxi via Alpha to holding point and hold short of runway 28.',
        },
        {
          speaker: 'Águia 21',
          text: 'Taxiando via Alfa, mantendo fora da pista 28. Prontos para decolagem em dois minutos.',
          english: 'Taxiing via Alpha, holding short runway 28. Ready for departure in two minutes.',
        },
        {
          speaker: 'Torre',
          text: 'Águia 21, vento 270 com 12 nós, pista 28, autorizado decolagem. Suba e mantenha nível de voo dois quatro zero.',
          english:
            'Eagle 21, wind 270 at 12 knots, runway 28, cleared for takeoff. Climb and maintain flight level 240.',
        },
        {
          speaker: 'Águia 21',
          text: 'Autorizado decolagem pista 28, subindo para nível de voo dois quatro zero, Águia 21.',
          english: 'Cleared for takeoff runway 28, climbing to flight level 240, Eagle 21.',
        },
      ],
    },
  },
  {
    id: 'script-rotary-medevac',
    specialty: 'flight_ops',
    domain: 'aviation_logistics',
    title: 'Rotary-Wing Confined LZ & MEDEVAC Hoist Coordination',
    context: 'Helicopter aircrew coordinating LZ hazards, smoke mark, and hover hoist extraction with a ground team.',
    keyTerms: {
      es: [
        'zona de aterrizaje (ZA / HLZ)',
        'vuelo estacionario',
        'grúa de rescate',
        'nube de polvo (brownout)',
        'lentes de visión nocturna',
      ],
      pt: [
        'zona de pouso de helicópteros (ZPH)',
        'voo pairado',
        'guincho de resgate',
        'nuvem de poeira (brownout)',
        'evacuação aeromédica (EVAM)',
      ],
    },
    turns: {
      es: [
        {
          speaker: 'Rescate 04',
          text: 'Equipo en tierra, aquí Rescate 04, ala rotatoria a cinco minutos de la zona de aterrizaje. Informe obstáculos y viento.',
          english: 'Ground team, Rescue 04, rotary-wing five minutes from landing zone. Report obstacles and wind.',
        },
        {
          speaker: 'Equipo en Tierra',
          text: 'Rescate 04, zona despejada de fuego, pero hay cables de alta tensión al oeste y riesgo de nube de polvo. Marcamos con humo verde.',
          english:
            'Rescue 04, zone clear of fire, but there are high-tension wires to the west and brownout risk. Marking with green smoke.',
        },
        {
          speaker: 'Rescate 04',
          text: 'Contacto visual con humo verde. Ingresamos por el este y mantenemos vuelo estacionario a cuarenta pies para operar la grúa de rescate.',
          english:
            'Visual contact with green smoke. Coming in from the east and holding hover at forty feet to run the rescue hoist.',
        },
        {
          speaker: 'Equipo en Tierra',
          text: 'Recibido, paciente asegurado en camilla y listo para extracción MEDEVAC.',
          english: 'Copy, patient secured on litter and ready for MEDEVAC extraction.',
        },
        {
          speaker: 'Rescate 04',
          text: 'Paciente a bordo, grúa recogida. Iniciamos retorno a base hacia el hospital de campaña.',
          english: 'Patient aboard, hoist stowed. Starting return to base toward the field hospital.',
        },
      ],
      pt: [
        {
          speaker: 'Resgate 04',
          text: 'Equipe em terra, aqui Resgate 04, asa rotativa a cinco minutos da ZPH. Informe obstáculos e vento.',
          english: 'Ground team, Rescue 04, rotary-wing five minutes from HLZ. Report obstacles and wind.',
        },
        {
          speaker: 'Equipe em Terra',
          text: 'Resgate 04, área segura, porém há cabos de alta tensão a oeste e risco de nuvem de poeira. Marcando com fumaça verde.',
          english:
            'Rescue 04, area secure, however there are power lines to the west and brownout risk. Marking with green smoke.',
        },
        {
          speaker: 'Resgate 04',
          text: 'Contato visual com fumaça verde. Aproximando pelo leste; vamos manter voo pairado a quarenta pés para acionar o guincho de resgate.',
          english:
            'Visual contact with green smoke. Approaching from the east; we will hold hover at forty feet to run the rescue hoist.',
        },
        {
          speaker: 'Equipe em Terra',
          text: 'Ciente, paciente estabilizado na maca e pronto para a EVAM.',
          english: 'Copy, patient stabilized on litter and ready for MEDEVAC.',
        },
        {
          speaker: 'Resgate 04',
          text: 'Paciente a bordo e guincho recolhido. Iniciando retorno à base para o hospital de campanha.',
          english: 'Patient aboard and hoist stowed. Starting return to base to the field hospital.',
        },
      ],
    },
  },
  {
    id: 'script-agi-jtac',
    specialty: 'air_ground',
    domain: 'c2_comms',
    title: 'Air-to-Ground Integration (JTAC 9-Line & Deconfliction)',
    context:
      'Training talk-on and airspace coordination between a ground JTAC and an overhead close-air-support flight.',
    keyTerms: {
      es: [
        'integración aire-tierra',
        'controlador aéreo avanzado (JTAC / FAC)',
        'briefing de nueve líneas',
        'posiciones amigas',
        'evaluación de daños (BDA)',
      ],
      pt: [
        'integração ar-terra',
        'guia aéreo avançado (GAA / JTAC)',
        'briefing de nove linhas',
        'posições amigas',
        'avaliação de danos de batalha (BDA)',
      ],
    },
    turns: {
      es: [
        {
          speaker: 'JTAC Tierra',
          text: 'Cóndor 1, aquí Controlador Tierra en frecuencia táctica cifrada. ¿Listo para copiar briefing de nueve líneas?',
          english: 'Condor 1, Ground Controller on encrypted tactical frequency. Ready to copy 9-line brief?',
        },
        {
          speaker: 'Cóndor 1',
          text: 'Adelante con las nueve líneas, Cóndor 1 en estación a 12.000 pies con 40 minutos de autonomía.',
          english: 'Go ahead with 9-line, Condor 1 on station at 12,000 feet with 40 minutes playtime.',
        },
        {
          speaker: 'JTAC Tierra',
          text: 'Punto inicial Bravo, rumbo 090, distancia 8 millas, elevación 1.200 pies. Fuerzas amigas a 800 metros al sur, marcadas con panel naranja. Salida al oeste.',
          english:
            'IP Bravo, heading 090, distance 8 miles, elevation 1,200 feet. Friendlies 800 meters south, marked with orange panel. Egress west.',
        },
        {
          speaker: 'Cóndor 1',
          text: 'Colaciono elevación 1.200 pies y posiciones amigas al sur. Confirmamos zona de operación restringida libre de drones.',
          english: 'Read back elevation 1,200 feet and friendlies to the south. Confirming ROZ clear of drones.',
        },
        {
          speaker: 'JTAC Tierra',
          text: 'Afirmativo, espacio aéreo desconflictado. Reporte contacto visual en la guía visual para simulación de pasada y evaluación de daños.',
          english: 'Affirmative, airspace deconflicted. Report visual contact on talk-on for simulated pass and BDA.',
        },
      ],
      pt: [
        {
          speaker: 'GAA Terra',
          text: 'Condor 1, aqui Guia Aéreo Avançado na frequência tática cifrada. Pronto para copiar o briefing de nove linhas?',
          english: 'Condor 1, Ground JTAC on encrypted tactical frequency. Ready to copy 9-line brief?',
        },
        {
          speaker: 'Condor 1',
          text: 'Prossiga com as nove linhas, Condor 1 em estação a 12.000 pés com 40 minutos de autonomia.',
          english: 'Go ahead with 9-line, Condor 1 on station at 12,000 feet with 40 minutes playtime.',
        },
        {
          speaker: 'GAA Terra',
          text: 'Ponto inicial Bravo, proa 090, distância 8 milhas, elevação 1.200 pés. Tropas amigas a 800 metros ao sul, marcadas com painel laranja. Saída para oeste.',
          english:
            'IP Bravo, heading 090, distance 8 miles, elevation 1,200 feet. Friendlies 800 meters south, marked with orange panel. Egress west.',
        },
        {
          speaker: 'Condor 1',
          text: 'Cotejo elevação 1.200 pés e posições amigas ao sul. Confirmamos espaço aéreo desconflitado sem ARP na área.',
          english:
            'Read back elevation 1,200 feet and friendlies south. Confirming airspace deconflicted with no RPA in area.',
        },
        {
          speaker: 'GAA Terra',
          text: 'Afirmativo, área livre. Informe contato visual na orientação para a passagem simulada e avaliação de danos.',
          english: 'Affirmative, area clear. Report visual contact on talk-on for simulated pass and BDA.',
        },
      ],
    },
  },
  {
    id: 'script-isr-radar-cue',
    specialty: 'radar_isr',
    domain: 'maritime_surveillance',
    title: 'ISR Platform Cross-Cueing & Radar Track Handover',
    context:
      'Combined ISR liaison watch coordinating radar detection, EO/IR sensor cross-cueing, and PED dissemination with a partner air force.',
    keyTerms: {
      es: [
        'plataforma ISR',
        'cobertura radar',
        'radar SAR',
        'alerta cruzada (cross-cueing)',
        'procesamiento, explotación y difusión (PED)',
      ],
      pt: [
        'plataforma IVR / ISR',
        'cobertura radar',
        'radar SAR',
        'acionamento cruzado (cross-cueing)',
        'processamento, exploração e difusão (PED)',
      ],
    },
    turns: {
      es: [
        {
          speaker: 'Enlace ISR',
          text: 'Centro Conjunto, el radar costero detectó una traza marítima rápida sin respuesta IFF entrando al corredor norte.',
          english:
            'Joint Center, coastal radar detected a fast maritime track with no IFF response entering the northern corridor.',
        },
        {
          speaker: 'Operador RPA',
          text: 'Recibido. Estamos reorientando nuestra plataforma ISR para alerta cruzada. Debido a la nubosidad, iniciamos búsqueda con radar SAR.',
          english:
            'Copy. Re-tasking our ISR platform for cross-cueing. Due to cloud cover, starting search with SAR radar.',
        },
        {
          speaker: 'Enlace ISR',
          text: '¿Pueden compartir el video en tiempo real por el enlace de datos tácticos hacia la célula de fusión?',
          english: 'Can you share full-motion video over the tactical data link to the fusion cell?',
        },
        {
          speaker: 'Operador RPA',
          text: 'Afirmativo, bajamos debajo de la capa de nubes con sensor EO/IR y ya transmitimos FMV. El equipo de PED enviará el informe en diez minutos.',
          english:
            'Affirmative, descending below the cloud deck with EO/IR sensor and streaming FMV now. PED team will push the report in ten minutes.',
        },
        {
          speaker: 'Enlace ISR',
          text: 'Excelente. Prepararemos el relevo en estación en dos horas para mantener cobertura continua.',
          english: 'Excellent. We will schedule relief on station in two hours to maintain continuous coverage.',
        },
      ],
      pt: [
        {
          speaker: 'Ligação IVR',
          text: 'Centro Conjunto, o radar costeiro detectou um alvo marítimo rápido sem resposta de IFF entrando no corredor norte.',
          english:
            'Joint Center, coastal radar detected a fast maritime target with no IFF response entering the northern corridor.',
        },
        {
          speaker: 'Operador ARP',
          text: 'Ciente. Estamos redirecionando nossa plataforma IVR para acionamento cruzado. Por causa das nuvens, iniciamos a busca com radar SAR.',
          english:
            'Copy. Re-tasking our ISR platform for cross-cueing. Because of cloud cover, starting search with SAR radar.',
        },
        {
          speaker: 'Ligação IVR',
          text: 'Vocês conseguem transmitir o vídeo em tempo real pelo enlace de dados para a célula de fusão?',
          english: 'Can you stream full-motion video over the data link to the fusion cell?',
        },
        {
          speaker: 'Operador ARP',
          text: 'Afirmativo, já estamos abaixo das nuvens com sensor EO/IR transmitindo FMV. A equipe de PED difundirá o relatório em dez minutos.',
          english:
            'Affirmative, already below clouds with EO/IR sensor streaming FMV. PED team will disseminate the report in ten minutes.',
        },
        {
          speaker: 'Ligação IVR',
          text: 'Excelente. Vamos coordenar a rendição em estação em duas horas para manter vigilância contínua.',
          english: 'Excellent. We will coordinate relief on station in two hours to maintain continuous surveillance.',
        },
      ],
    },
  },
  {
    id: 'script-logistics-servers',
    specialty: 'logistics_it',
    domain: 'c2_comms',
    title: 'Airlift PPR Coordination & Deployable Server Outage',
    context:
      'Combined logistics & comms officers resolving a ramp PPR slot, fuel request, and tactical server failover.',
    keyTerms: {
      es: [
        'autorización previa (PPR)',
        'combustibles y lubricantes (POL)',
        'servidor desplegable',
        'conmutación a circuito de respaldo',
        'ancho de banda',
      ],
      pt: [
        'permissão prévia (PPR)',
        'querosene de aviação (QAV-1 / JP-8)',
        'servidor desdobrável',
        'migração para circuito reserva (failover)',
        'largura de banda',
      ],
    },
    turns: {
      es: [
        {
          speaker: 'Oficial Logístico',
          text: 'Oficial de enlace, el avión de transporte llega a las 1400Z con seis palés y carga peligrosa. ¿Está confirmado el PPR y el camión de combustible?',
          english:
            'Liaison officer, the airlift aircraft arrives at 1400Z with six pallets and HAZMAT. Are the PPR and fuel truck confirmed?',
        },
        {
          speaker: 'Enlace Base Anfitriona',
          text: 'Sí, el PPR está aprobado en plataforma 3 y el equipo de POL tiene listo el Jet A-1 y la planta eléctrica externa.',
          english: 'Yes, PPR is approved on ramp 3 and POL has Jet A-1 and the ground power unit ready.',
        },
        {
          speaker: 'Oficial Logístico',
          text: 'Además, tuvimos una caída de red en el servidor desplegable del puesto de mando y no podemos descargar la ATO actualizada.',
          english:
            'Also, we had a network outage on the command post deployable server and cannot pull the updated ATO.',
        },
        {
          speaker: 'Enlace Base Anfitriona',
          text: 'Nuestro escuadrón de comunicaciones activó la conmutación al circuito satelital de respaldo y ya revisa el conmutador de fibra óptica.',
          english:
            'Our comms squadron activated failover to the backup satellite circuit and is checking the fiber-optic switch now.',
        },
        {
          speaker: 'Oficial Logístico',
          text: 'Gracias; prioricen el ancho de banda para la ATO y el manifiesto de carga hasta restablecer el enlace principal.',
          english: 'Thanks; prioritize bandwidth for the ATO and cargo manifest until the primary link is restored.',
        },
      ],
      pt: [
        {
          speaker: 'Oficial de Logística',
          text: 'Oficial de ligação, a aeronave de transporte pousa às 1400Z com seis paletes e carga perigosa. O PPR e o caminhão de QAV-1 estão confirmados?',
          english:
            'Liaison officer, the transport aircraft lands at 1400Z with six pallets and HAZMAT. Are the PPR and QAV-1 truck confirmed?',
        },
        {
          speaker: 'Ligação Base Anfitriã',
          text: 'Sim, PPR aprovado no box 3, caminhão de QAV-1 posicionado e fonte externa de energia pronta no pátio.',
          english: 'Yes, PPR approved at spot 3, QAV-1 truck positioned, and external GPU ready on the ramp.',
        },
        {
          speaker: 'Oficial de Logística',
          text: 'Além disso, tivemos uma queda no servidor desdobrável do posto de comando e não conseguimos baixar a ATO atualizada.',
          english: 'Also, we had an outage on the command post deployable server and cannot download the updated ATO.',
        },
        {
          speaker: 'Ligação Base Anfitriã',
          text: 'O esquadrão de comunicações já ativou a migração para o circuito satélite reserva e está testando a fibra óptica do switch.',
          english:
            'The comms squadron already activated failover to the backup satellite circuit and is testing the switch fiber optic.',
        },
        {
          speaker: 'Oficial de Logística',
          text: 'Obrigado; priorizem largura de banda para a ATO e o manifesto de carga até restabelecer o enlace principal.',
          english: 'Thank you; prioritize bandwidth for the ATO and cargo manifest until the primary link is restored.',
        },
      ],
    },
  },
];
