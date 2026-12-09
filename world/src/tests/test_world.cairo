#[cfg(test)]
mod tests {
    use dojo::model::ModelStorage;
    use dojo::world::{WorldStorageTrait, world};
    use dojo_cairo_test::{
        ContractDef, ContractDefTrait, NamespaceDef, TestResource, WorldStorageTestTrait,
        spawn_test_world,
    };
    use kamui_game::models::{Direction, Position, m_Position};
    use kamui_game::systems::actions::{IActionsDispatcher, IActionsDispatcherTrait, actions};
    use starknet::ContractAddress;

    fn namespace_def() -> NamespaceDef {
        NamespaceDef {
            namespace: "kamui_game",
            resources: [
                TestResource::Model(m_Position::TEST_CLASS_HASH),
                TestResource::Event(actions::e_Moved::TEST_CLASS_HASH),
                TestResource::Contract(actions::TEST_CLASS_HASH),
            ]
                .span(),
        }
    }

    fn contract_defs() -> Span<ContractDef> {
        [
            ContractDefTrait::new(@"kamui_game", @"actions")
                .with_writer_of([dojo::utils::bytearray_hash(@"kamui_game")].span())
        ]
            .span()
    }

    #[test]
    #[available_gas(30000000)]
    fn a_move_is_recorded_for_the_caller() {
        let caller: ContractAddress = 0.try_into().unwrap();
        let mut world = spawn_test_world(world::TEST_CLASS_HASH, [namespace_def()].span());
        world.sync_perms_and_inits(contract_defs());
        let (contract_address, _) = world.dns(@"actions").unwrap();
        let game = IActionsDispatcher { contract_address };

        game.move(Direction::Right);
        game.move(Direction::Down);

        let stored: Position = world.read_model(caller);
        assert(stored.x == 1 && stored.y == 1 && stored.moves == 2, 'wrong position');
        let read = game.position(caller);
        assert(read.x == 1 && read.y == 1 && read.moves == 2, 'view disagrees');
    }

    #[test]
    #[available_gas(30000000)]
    fn a_step_off_the_board_counts_but_does_not_move() {
        let caller: ContractAddress = 0.try_into().unwrap();
        let mut world = spawn_test_world(world::TEST_CLASS_HASH, [namespace_def()].span());
        world.sync_perms_and_inits(contract_defs());
        let (contract_address, _) = world.dns(@"actions").unwrap();
        let game = IActionsDispatcher { contract_address };

        game.move(Direction::Left);

        let stored: Position = world.read_model(caller);
        assert(stored.x == 0 && stored.y == 0 && stored.moves == 1, 'moved off the board');
    }
}
