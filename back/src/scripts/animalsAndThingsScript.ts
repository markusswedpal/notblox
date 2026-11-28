import Rapier from '../physics/rapier.js'
import { Entity } from '@shared/entity/Entity.js'
import { EntityManager } from '@shared/system/EntityManager.js'
import { EventSystem } from '@shared/system/EventSystem.js'
import { PlayerComponent } from '@shared/component/PlayerComponent.js'
import { PositionComponent } from '@shared/component/PositionComponent.js'
import { RotationComponent } from '@shared/component/RotationComponent.js'
import { SizeComponent } from '@shared/component/SizeComponent.js'
import { ColorComponent } from '@shared/component/ColorComponent.js'
import { TextComponent } from '@shared/component/TextComponent.js'
import { SingleSizeComponent } from '@shared/component/SingleSizeComponent.js'
import { ServerMeshComponent } from '@shared/component/ServerMeshComponent.js'
import { ProximityPromptComponent } from '@shared/component/ProximityPromptComponent.js'
import { NetworkDataComponent } from '@shared/network/NetworkDataComponent.js'
import { SerializedEntityType, SerializedMessageType } from '@shared/network/server/serialized.js'
import { ComponentAddedEvent } from '@shared/component/events/ComponentAddedEvent.js'
import { ComponentRemovedEvent } from '@shared/component/events/ComponentRemovedEvent.js'
import { EntityDestroyedEvent } from '@shared/component/events/EntityDestroyedEvent.js'
import { MessageEvent } from '../ecs/component/events/MessageEvent.js'
import { BoxColliderComponent } from '../ecs/component/physics/BoxColliderComponent.js'
import { ColliderPropertiesComponent } from '../ecs/component/physics/ColliderPropertiesComponent.js'
import { DynamicRigidBodyComponent } from '../ecs/component/physics/DynamicRigidBodyComponent.js'
import { KinematicRigidBodyComponent } from '../ecs/component/physics/KinematicRigidBodyComponent.js'
import { ScriptableSystem } from '../ecs/system/ScriptableSystem.js'
import { ChatComponent } from '../ecs/component/tag/TagChatComponent.js'
import { FloatingText } from '../ecs/entity/FloatingText.js'
import { Mesh } from '../ecs/entity/Mesh.js'

// ---- Config --------------------------------------------------------------

const animalUrl = 'https://notbloxo.fra1.cdn.digitaloceanspaces.com/Notblox-Assets/animal/'
const crateUrl = 'https://notbloxo.fra1.cdn.digitaloceanspaces.com/Notblox-Assets/base/Crate.glb'

const START_MONEY = 25
const BASE_CAPACITY = 8
const STEAL_PROTECTION_MS = 15000 // A freshly bought/stolen animal can't be stolen right away
const PATH_HALF_LENGTH = 160 // Animals walk from -x to +x along the green road
const PATH_HALF_WIDTH = 7
const PATH_SPEED = 6 // units/second
const PATH_SPAWN_INTERVAL_MS = 2500
const PATH_MAX_ANIMALS = 14

interface SpeciesData {
  name: string
  emoji: string
  price: number
  income: number // kr per second
  file: string
}

interface MutationData {
  name: string
  emoji: string
  weight: number
  priceMultiplier: number
  incomeMultiplier: number
  size: number
}

// Every animal costs something different
const SPECIES: SpeciesData[] = [
  { name: 'Chick', emoji: '🐤', price: 10, income: 1, file: 'Chick.glb' },
  { name: 'Pig', emoji: '🐷', price: 25, income: 2, file: 'Pig.glb' },
  { name: 'Chicken', emoji: '🐔', price: 50, income: 4, file: 'Chicken.glb' },
  { name: 'Cat', emoji: '🐱', price: 75, income: 6, file: 'Cat.glb' },
  { name: 'Sheep', emoji: '🐑', price: 120, income: 10, file: 'Sheep.glb' },
  { name: 'Dog', emoji: '🐶', price: 250, income: 22, file: 'Dog.glb' },
  { name: 'Raccoon', emoji: '🦝', price: 500, income: 45, file: 'Raccoon.glb' },
  { name: 'Horse', emoji: '🐴', price: 1000, income: 90, file: 'Horse.glb' },
  { name: 'Wolf', emoji: '🐺', price: 2000, income: 180, file: 'Wolf.glb' },
]

// Mutations earn more money, but cost more
const MUTATIONS: MutationData[] = [
  { name: '', emoji: '', weight: 78, priceMultiplier: 1, incomeMultiplier: 1, size: 1 },
  { name: 'Gold', emoji: '🟡', weight: 14, priceMultiplier: 2.5, incomeMultiplier: 3, size: 1.2 },
  { name: 'Diamond', emoji: '💎', weight: 6, priceMultiplier: 7.5, incomeMultiplier: 8, size: 1.4 },
  { name: 'Rainbow', emoji: '🌈', weight: 2, priceMultiplier: 20, incomeMultiplier: 25, size: 1.7 },
]

interface Animal {
  species: SpeciesData
  mutation: MutationData
  price: number
  income: number
}

interface PathAnimal extends Animal {
  entity: Entity
  lane: number // z offset on the road
  x: number
}

interface OwnedAnimal extends Animal {
  entity: Entity
  ownerId: number
  slotIndex: number // position inside the owner's base
  protectedUntil: number
}

interface PlayerData {
  name: string
  money: number
  baseIndex: number | null
  animals: OwnedAnimal[]
}

interface BaseData {
  center: { x: number; z: number }
  sign: FloatingText
  ownerId: number | null
}

// ---- World ---------------------------------------------------------------

const entityManager = EntityManager.getInstance()
const allEntities = entityManager.getAllEntities()
const chatEntity = EntityManager.getFirstEntityWithComponent(allEntities, ChatComponent)!

/** Static block. Solid blocks are kinematic bodies, non-solid ones are decoration only. */
function createBlock(
  center: { x: number; y: number; z: number },
  half: { x: number; y: number; z: number },
  color: string,
  solid: boolean
) {
  const entity = EntityManager.createEntity(SerializedEntityType.CUBE)
  const position = new PositionComponent(entity.id, center.x, center.y, center.z)
  const rotation = new RotationComponent(entity.id, 0, 0, 0, 0)
  const mesh = new ServerMeshComponent(entity.id, crateUrl)
  const size = new SizeComponent(entity.id, half.x, half.y, half.z)
  const colorComponent = new ColorComponent(entity.id, color)
  entity.addComponent(position)
  entity.addComponent(rotation)
  entity.addComponent(mesh)
  entity.addComponent(size)
  entity.addComponent(colorComponent)
  if (solid) {
    entity.addComponent(new KinematicRigidBodyComponent(entity.id))
    entity.addComponent(
      new ColliderPropertiesComponent(entity.id, { friction: 0.1, restitution: 0 })
    )
    entity.addComponent(new BoxColliderComponent(entity.id))
  }
  entity.addComponent(
    new NetworkDataComponent(entity.id, entity.type, [
      position,
      rotation,
      mesh,
      size,
      colorComponent,
    ])
  )
  return entity
}

// Big map: grass ground with a green road through the middle where the animals walk
createBlock({ x: 0, y: -1, z: 0 }, { x: 230, y: 1, z: 150 }, '#4c9a3a', true)
createBlock({ x: 0, y: 0.05, z: 0 }, { x: PATH_HALF_LENGTH + 20, y: 0.05, z: PATH_HALF_WIDTH + 2 }, '#1f7a2a', false)

// Own base per player: 5 plots north and 5 plots south of the road
const bases: BaseData[] = []
const BASE_HALF = 22
for (const z of [-60, 60]) {
  for (let i = 0; i < 5; i++) {
    const x = -124 + i * 62
    createBlock({ x, y: 0.1, z }, { x: BASE_HALF, y: 0.1, z: BASE_HALF }, '#c8a165', false)
    bases.push({
      center: { x, z },
      sign: new FloatingText('🏠 Free base', x, 8, z, 400),
      ownerId: null,
    })
  }
}

// ---- State ---------------------------------------------------------------

const players = new Map<number, PlayerData>()
const pathAnimals = new Map<number, PathAnimal>()
let spawnTimer = 0
let incomeTimer = 0

// ---- Messaging helpers ---------------------------------------------------

function sendGlobalChatMessage(author: string, message: string) {
  EventSystem.addEvent(
    new MessageEvent(chatEntity.id, author, message, SerializedMessageType.GLOBAL_CHAT)
  )
}

function sendTargeted(author: string, message: string, targetPlayerIds: number[]) {
  EventSystem.addEvent(
    new MessageEvent(
      chatEntity.id,
      author,
      message,
      SerializedMessageType.TARGETED_NOTIFICATION,
      targetPlayerIds
    )
  )
  EventSystem.addEvent(
    new MessageEvent(
      chatEntity.id,
      author,
      message,
      SerializedMessageType.TARGETED_CHAT,
      targetPlayerIds
    )
  )
}

// ---- Helpers -------------------------------------------------------------

function destroyEntity(entity: Entity) {
  EventSystem.addNetworkEvent(new EntityDestroyedEvent(entity.id))
}

function formatMoney(amount: number) {
  return `${Math.floor(amount)}kr`
}

function totalIncome(player: PlayerData) {
  return player.animals.reduce((sum, a) => sum + a.income, 0)
}

function animalLabel(animal: Animal) {
  const mutation = animal.mutation.name ? ` ${animal.mutation.emoji} ${animal.mutation.name}` : ''
  return `${animal.species.emoji} ${animal.species.name}${mutation} (+${animal.income}kr/s)`
}

function updateBaseSign(player: PlayerData) {
  if (player.baseIndex === null) return
  bases[player.baseIndex].sign.updateText(
    `🏠 ${player.name}'s base<br/>💰 ${formatMoney(player.money)} | +${totalIncome(player)}kr/s | 🐾 ${player.animals.length}/${BASE_CAPACITY}`
  )
}

function weightedMutation(): MutationData {
  const total = MUTATIONS.reduce((sum, m) => sum + m.weight, 0)
  let roll = Math.random() * total
  for (const mutation of MUTATIONS) {
    roll -= mutation.weight
    if (roll < 0) return mutation
  }
  return MUTATIONS[0]
}

function randomAnimal(): Animal {
  // Cheaper animals are more common than expensive ones
  const weights = SPECIES.map((_, i) => SPECIES.length - i)
  let roll = Math.random() * weights.reduce((a, b) => a + b, 0)
  let species = SPECIES[0]
  for (let i = 0; i < SPECIES.length; i++) {
    roll -= weights[i]
    if (roll < 0) {
      species = SPECIES[i]
      break
    }
  }
  const mutation = weightedMutation()
  return {
    species,
    mutation,
    price: Math.round(species.price * mutation.priceMultiplier),
    income: Math.round(species.income * mutation.incomeMultiplier),
  }
}

function createAnimalMesh(animal: Animal, x: number, z: number, label: string) {
  const mesh = new Mesh({
    position: { x, y: 1.5, z },
    meshUrl: `${animalUrl}${animal.species.file}`,
    colliderProperties: { isSensor: true },
    physicsProperties: { mass: 0, gravityScale: 0 },
  })
  const entity = mesh.entity
  entity.addNetworkComponent(new TextComponent(entity.id, label, 0, 3, 0, 60))
  entity.addNetworkComponent(new SingleSizeComponent(entity.id, 2 * animal.mutation.size))
  return entity
}

function moveBody(entity: Entity, x: number, y: number, z: number) {
  const body = entity.getComponent(DynamicRigidBodyComponent)?.body
  if (!body) return
  body.setTranslation(new Rapier.Vector3(x, y, z), true)
  body.setLinvel(new Rapier.Vector3(0, 0, 0), true)
}

function teleportPlayer(playerId: number, x: number, z: number) {
  const entity = EntityManager.getEntityById(allEntities, playerId)
  if (entity) moveBody(entity, x, 4, z)
}

// ---- Bases ---------------------------------------------------------------

function slotPosition(baseIndex: number, slotIndex: number) {
  const { center } = bases[baseIndex]
  return {
    x: center.x + ((slotIndex % 4) - 1.5) * 10,
    z: center.z + (Math.floor(slotIndex / 4) - 0.5) * 12,
  }
}

function freeSlot(player: PlayerData): number | null {
  if (player.baseIndex === null) return null
  for (let i = 0; i < BASE_CAPACITY; i++) {
    if (!player.animals.some((a) => a.slotIndex === i)) return i
  }
  return null
}

/** Places an animal in the player's base. Gives it a prompt so other players can steal it. */
function placeAnimalInBase(playerId: number, animal: Animal, slotIndex: number) {
  const player = players.get(playerId)!
  const pos = slotPosition(player.baseIndex!, slotIndex)
  const entity = createAnimalMesh(animal, pos.x, pos.z, animalLabel(animal))

  const owned: OwnedAnimal = {
    ...animal,
    entity,
    ownerId: playerId,
    slotIndex,
    protectedUntil: Date.now() + STEAL_PROTECTION_MS,
  }
  player.animals.push(owned)

  entity.addNetworkComponent(
    new ProximityPromptComponent(entity.id, {
      text: `🖐️ Steal ${animal.species.name}`,
      onInteract: (thiefEntity) => stealAnimal(thiefEntity.id, owned),
      interactionCooldown: 1000,
      holdDuration: 0,
      maxInteractDistance: 8,
    })
  )
  updateBaseSign(player)
}

function removeOwnedAnimal(owned: OwnedAnimal) {
  const owner = players.get(owned.ownerId)
  if (owner) {
    owner.animals = owner.animals.filter((a) => a !== owned)
    updateBaseSign(owner)
  }
  destroyEntity(owned.entity)
}

function stealAnimal(thiefId: number, owned: OwnedAnimal) {
  const thief = players.get(thiefId)
  const victim = players.get(owned.ownerId)
  if (!thief || !victim || !owned.entity) return

  if (thiefId === owned.ownerId) {
    sendTargeted('🐾', `This is your ${owned.species.name}! It earns ${owned.income}kr/s.`, [
      thiefId,
    ])
    return
  }
  if (thief.baseIndex === null || freeSlot(thief) === null) {
    sendTargeted('❌', `Your base is full (${BASE_CAPACITY} animals) or missing!`, [thiefId])
    return
  }
  const remaining = owned.protectedUntil - Date.now()
  if (remaining > 0) {
    sendTargeted('🛡️', `Protected for ${Math.ceil(remaining / 1000)} more seconds!`, [thiefId])
    return
  }

  const animal: Animal = {
    species: owned.species,
    mutation: owned.mutation,
    price: owned.price,
    income: owned.income,
  }
  const victimId = owned.ownerId
  removeOwnedAnimal(owned)
  placeAnimalInBase(thiefId, animal, freeSlot(thief)!)

  sendTargeted('🦹 Stolen!', `You stole a ${animalLabel(animal)} from ${victim.name}!`, [thiefId])
  sendTargeted('😱 Robbed!', `${thief.name} stole your ${animalLabel(animal)}!`, [victimId])
  sendGlobalChatMessage('🦹', `${thief.name} stole a ${animal.species.name} from ${victim.name}!`)
}

// ---- Path animals --------------------------------------------------------

function spawnPathAnimal() {
  const animal = randomAnimal()
  const lane = (Math.random() * 2 - 1) * (PATH_HALF_WIDTH - 2)
  const x = -PATH_HALF_LENGTH
  const label = `${animalLabel(animal)}<br/>${formatMoney(animal.price)}`
  const entity = createAnimalMesh(animal, x, lane, label)
  const pathAnimal: PathAnimal = { ...animal, entity, lane, x }
  pathAnimals.set(entity.id, pathAnimal)

  entity.addNetworkComponent(
    new ProximityPromptComponent(entity.id, {
      text: `💰 Buy ${animal.species.name} (${formatMoney(animal.price)})`,
      onInteract: (buyerEntity) => buyAnimal(buyerEntity.id, pathAnimal),
      interactionCooldown: 500,
      holdDuration: 0,
      maxInteractDistance: 10,
    })
  )
}

function buyAnimal(buyerId: number, pathAnimal: PathAnimal) {
  const buyer = players.get(buyerId)
  if (!buyer || !pathAnimals.has(pathAnimal.entity.id)) return

  if (buyer.baseIndex === null) {
    sendTargeted('❌', 'All bases are taken, you cannot buy animals right now.', [buyerId])
    return
  }
  if (buyer.money < pathAnimal.price) {
    sendTargeted('❌ Not enough money', `You need ${formatMoney(pathAnimal.price - buyer.money)} more.`, [buyerId])
    return
  }
  const slot = freeSlot(buyer)
  if (slot === null) {
    sendTargeted('❌', `Your base is full (${BASE_CAPACITY} animals).`, [buyerId])
    return
  }

  buyer.money -= pathAnimal.price
  pathAnimals.delete(pathAnimal.entity.id)
  destroyEntity(pathAnimal.entity)
  placeAnimalInBase(buyerId, pathAnimal, slot)

  sendTargeted('🛒 Bought!', `${animalLabel(pathAnimal)} for ${formatMoney(pathAnimal.price)}. Go to your base with /base`, [buyerId])
  if (pathAnimal.mutation.name) {
    sendGlobalChatMessage('✨', `${buyer.name} bought a ${animalLabel(pathAnimal)}!`)
  }
}

// ---- Players -------------------------------------------------------------

function joinPlayer(playerId: number) {
  const entity = EntityManager.getEntityById(allEntities, playerId)
  const name = entity?.getComponent(PlayerComponent)?.name ?? `Player${playerId}`
  const baseIndex = bases.findIndex((b) => b.ownerId === null)
  const player: PlayerData = {
    name,
    money: START_MONEY,
    baseIndex: baseIndex >= 0 ? baseIndex : null,
    animals: [],
  }
  players.set(playerId, player)
  if (baseIndex >= 0) {
    bases[baseIndex].ownerId = playerId
    updateBaseSign(player)
  }

  sendTargeted(
    '🐾 Animals & Things',
    `Welcome ${name}! You have ${START_MONEY}kr. Buy animals on the green road, they earn money in your base. Steal from others! /help for commands.`,
    [playerId]
  )
}

function leavePlayer(playerId: number) {
  const player = players.get(playerId)
  if (!player) return
  for (const animal of [...player.animals]) destroyEntity(animal.entity)
  if (player.baseIndex !== null) {
    const base = bases[player.baseIndex]
    base.ownerId = null
    base.sign.updateText('🏠 Free base')
  }
  players.delete(playerId)
  sendGlobalChatMessage('👋', `${player.name} left.`)
}

function handleCommand(playerId: number, content: string) {
  const player = players.get(playerId)
  if (!player) return
  const command = content.split(' ')[0].toLowerCase()

  if (command === '/help') {
    sendTargeted('🤖', 'Commands: /help, /money, /base (go to your base), /road (go to the road)', [playerId])
  } else if (command === '/money') {
    sendTargeted('💰', `You have ${formatMoney(player.money)} (+${totalIncome(player)}kr/s)`, [playerId])
  } else if (command === '/base' && player.baseIndex !== null) {
    const { center } = bases[player.baseIndex]
    teleportPlayer(playerId, center.x, center.z)
  } else if (command === '/road') {
    teleportPlayer(playerId, 0, 0)
  }
}

// ---- Game loop -----------------------------------------------------------

ScriptableSystem.update = (dt) => {
  for (const event of EventSystem.getEventsWrapped(ComponentRemovedEvent, PlayerComponent)) {
    leavePlayer(event.entityId)
  }
  for (const event of EventSystem.getEventsWrapped(ComponentAddedEvent, PlayerComponent)) {
    joinPlayer(event.entityId)
  }

  for (const event of EventSystem.getEvents(MessageEvent)) {
    if (event.messageType !== SerializedMessageType.GLOBAL_CHAT) continue
    if (event.content.startsWith('/')) handleCommand(event.entityId, event.content)
  }

  // Walking animals
  spawnTimer += dt
  if (spawnTimer >= PATH_SPAWN_INTERVAL_MS && pathAnimals.size < PATH_MAX_ANIMALS) {
    spawnTimer = 0
    spawnPathAnimal()
  }
  for (const [id, animal] of pathAnimals) {
    animal.x += (PATH_SPEED * dt) / 1000
    if (animal.x > PATH_HALF_LENGTH) {
      pathAnimals.delete(id)
      destroyEntity(animal.entity)
      continue
    }
    moveBody(animal.entity, animal.x, 1.5, animal.lane)
  }

  // Income, once per second
  incomeTimer += dt
  if (incomeTimer >= 1000) {
    const seconds = Math.floor(incomeTimer / 1000)
    incomeTimer -= seconds * 1000
    for (const player of players.values()) {
      const income = totalIncome(player)
      if (income === 0) continue
      player.money += income * seconds
      updateBaseSign(player)
    }
  }
}
