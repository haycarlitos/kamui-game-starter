use kamui_game::models::{Direction, Position};
use starknet::ContractAddress;

#[starknet::interface]
pub trait IActions<T> {
    /// Moves the caller's piece one square. The caller is the account that executes the call:
    /// with a Kamui session that is the player's account, not the session key.
    fn move(ref self: T, direction: Direction);
    /// Where `player` stands. A player who never moved is at (0, 0) with 0 moves.
    fn position(self: @T, player: ContractAddress) -> Position;
}

#[dojo::contract]
pub mod actions {
    use dojo::event::EventStorage;
    use dojo::model::ModelStorage;
    use kamui_game::models::PositionTrait;
    use starknet::{ContractAddress, get_caller_address};
    use super::{Direction, IActions, Position};

    #[derive(Copy, Drop, Serde)]
    #[dojo::event]
    pub struct Moved {
        #[key]
        pub player: ContractAddress,
        pub direction: Direction,
        pub x: u32,
        pub y: u32,
    }

    #[abi(embed_v0)]
    impl ActionsImpl of IActions<ContractState> {
        fn move(ref self: ContractState, direction: Direction) {
            let mut world = self.world_default();
            let player = get_caller_address();
            let before: Position = world.read_model(player);
            let after = before.step(direction);
            world.write_model(@after);
            world.emit_event(@Moved { player, direction, x: after.x, y: after.y });
        }

        fn position(self: @ContractState, player: ContractAddress) -> Position {
            let world = self.world_default();
            world.read_model(player)
        }
    }

    #[generate_trait]
    impl InternalImpl of InternalTrait {
        fn world_default(self: @ContractState) -> dojo::world::WorldStorage {
            self.world(@"kamui_game")
        }
    }
}
