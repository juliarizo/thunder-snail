# Thunder Snail

Joc web multijugador per a 2–4 persones. La interfície és en català i està feta amb HTML, CSS i JavaScript. Node.js sincronitza els moviments i les rondes entre els navegadors amb Server-Sent Events.

## Executar el joc

Amb Node.js 20 o posterior, executa `npm start` i obre [localhost:3000](http://localhost:3000). El joc funciona sense instal·lar dependències. Per provar el multijugador al mateix ordinador, obre dues pestanyes i entra a la mateixa sala amb noms diferents.

Per jugar des de dispositius diferents a la mateixa xarxa, tots han d’obrir l’adreça IP local de l’ordinador que executa el servidor, amb el port `3000`. Per jugar per Internet, cal allotjar el servidor Node.js i compartir-ne l’adreça. Es pot configurar el port amb la variable d’entorn `PORT`. Les sales són en memòria i es perden quan s’atura el servidor.

## Regles

1. Crea una partida i comparteix el codi. L’amfitrió pot començar quan hi hagi almenys dos jugadors connectats.
2. Mou el cargol amb WASD, les fletxes o els controls tàctils. Tens 20 segons per recollir flors abans que caigui la sal.
3. Si la teva defensa iguala o supera el dany de la sal, guanyes una moneda. Si et falta defensa, perds la vida de la ronda i no guanyes cap moneda. A la ronda següent recuperes la vida i tornes a recollir flors des de zero.
4. El dany inicial és de 5 i es duplica a cada ronda. Cada flor dóna tanta defensa com una cinquena part del dany de la ronda. El mapa comença amb 60 flors i en perd quatre per ronda, fins a un mínim de 14.
5. El joc acaba quan algú arriba a 10 monedes. Si més d’un jugador hi arriba a la mateixa ronda, comparteixen la primera posició. Des del podi podeu tornar a la mateixa sala.
